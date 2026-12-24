export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  ok: boolean;
  provider: string;
  query: string;
  results: WebSearchResultItem[];
  error?: string;
}

function decodeBasicHtml(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function unwrapDuckDuckGoUrl(rawHref: string): string {
  const decoded = rawHref.replace(/&amp;/g, '&').trim();
  if (decoded.startsWith('//')) {
    return `https:${decoded}`;
  }
  try {
    const parsed = new URL(decoded.startsWith('http') ? decoded : `https://duckduckgo.com${decoded}`);
    const uddg = parsed.searchParams.get('uddg');
    if (uddg && /^https?:\/\//i.test(uddg)) {
      return uddg;
    }
    return parsed.toString();
  } catch {
    return decoded;
  }
}

async function searchViaTavily(
  query: string,
  maxResults: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse> {
  const resp = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      search_depth: 'basic',
    }),
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Tavily HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  const results: WebSearchResultItem[] = (data.results ?? [])
    .filter((r) => typeof r.url === 'string' && r.url)
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? '').slice(0, 140),
      url: String(r.url ?? ''),
      snippet: String(r.content ?? '').slice(0, 320),
    }));
  return { ok: true, provider: 'tavily', query, results };
}

async function searchViaSerper(
  query: string,
  maxResults: number,
  apiKey: string,
  signal?: AbortSignal,
): Promise<WebSearchResponse> {
  const resp = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey,
    },
    body: JSON.stringify({ q: query, num: maxResults }),
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Serper HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>;
  };
  const results: WebSearchResultItem[] = (data.organic ?? [])
    .filter((r) => typeof r.link === 'string' && r.link)
    .slice(0, maxResults)
    .map((r) => ({
      title: String(r.title ?? '').slice(0, 140),
      url: String(r.link ?? ''),
      snippet: String(r.snippet ?? '').slice(0, 320),
    }));
  return { ok: true, provider: 'serper', query, results };
}

async function searchViaDuckDuckGoHtml(
  query: string,
  maxResults: number,
  signal?: AbortSignal,
): Promise<WebSearchResponse> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const resp = await fetch(url, {
    method: 'GET',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    signal,
  });
  if (!resp.ok) {
    throw new Error(`DuckDuckGo HTTP ${resp.status}`);
  }
  const html = await resp.text();
  const results: WebSearchResultItem[] = [];
  const blockRe =
    /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;

  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(html)) !== null && results.length < maxResults) {
    const href = unwrapDuckDuckGoUrl(m[1] ?? '');
    const title = decodeBasicHtml(m[2] ?? '');
    const snippet = decodeBasicHtml(m[3] ?? m[4] ?? '');
    if (!href || !/^https?:\/\//i.test(href) || !title) continue;
    results.push({
      title: title.slice(0, 140),
      url: href,
      snippet: snippet.slice(0, 320),
    });
  }

  return {
    ok: true,
    provider: 'duckduckgo',
    query,
    results,
  };
}

/**
 * 通用实时公网检索原语：
 * - 优先使用已配置的 Tavily / Serper 搜索 API；
 * - 未配置商业搜索 Key 时自动使用 DuckDuckGo 公开检索，零硬编码本地知识库。
 */
export async function performWebSearch(params: {
  query: string;
  maxResults?: number;
  signal?: AbortSignal;
}): Promise<WebSearchResponse> {
  const query = params.query.trim().slice(0, 260);
  if (!query) {
    return { ok: false, provider: 'none', query: '', results: [], error: '检索关键词不能为空' };
  }
  const maxResults = Math.max(1, Math.min(8, Math.floor(params.maxResults ?? 5)));
  const timeoutSignal = AbortSignal.timeout(12_000);
  const combinedSignal = params.signal
    ? AbortSignal.any([params.signal, timeoutSignal])
    : timeoutSignal;

  try {
    const tavilyKey = process.env.TAVILY_API_KEY?.trim();
    if (tavilyKey) {
      return await searchViaTavily(query, maxResults, tavilyKey, combinedSignal);
    }
    const serperKey = process.env.SERPER_API_KEY?.trim();
    if (serperKey) {
      return await searchViaSerper(query, maxResults, serperKey, combinedSignal);
    }
    return await searchViaDuckDuckGoHtml(query, maxResults, combinedSignal);
  } catch (err) {
    return {
      ok: false,
      provider: 'web_search',
      query,
      results: [],
      error: err instanceof Error ? err.message.slice(0, 200) : String(err),
    };
  }
}
