import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiClientError } from '../lib/api';
import { useWorkspaceStore } from '../stores/useWorkspaceStore';

export type VoiceInputStatus = 'idle' | 'recording' | 'transcribing';
export type VoiceInputEngine = 'server' | 'browser' | 'none';

export interface UseVoiceInputOptions {
  language?: string;
  prompt?: string;
  onResult: (text: string) => void;
  onError?: (message: string) => void;
}

export interface UseVoiceInputReturn {
  status: VoiceInputStatus;
  engine: VoiceInputEngine;
  activeEngine: VoiceInputEngine;
  isSupported: boolean;
  durationSec: number;
  maxDurationSec: number;
  volumeLevel: number;
  interimText: string;
  errorMessage: string | null;
  providerLabel: string | null;
  start: () => Promise<void>;
  stop: () => void;
  cancel: () => void;
  clearError: () => void;
}

interface BrowserSpeechRecognitionAlternative {
  transcript: string;
  confidence?: number;
}

interface BrowserSpeechRecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechRecognitionAlternative;
}

interface BrowserSpeechRecognitionResultList {
  length: number;
  [index: number]: BrowserSpeechRecognitionResult;
}

interface BrowserSpeechRecognitionEvent extends Event {
  resultIndex: number;
  results: BrowserSpeechRecognitionResultList;
}

interface BrowserSpeechRecognitionErrorEvent extends Event {
  error: string;
  message?: string;
}

interface BrowserSpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onsoundstart?: (() => void) | null;
  onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

type WindowWithVoiceApis = Window & {
  SpeechRecognition?: BrowserSpeechRecognitionCtor;
  webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

const PREFERRED_AUDIO_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
] as const;

const DEFAULT_MAX_DURATION_SEC = 60;

function getSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as WindowWithVoiceApis;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as WindowWithVoiceApis;
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function isVoiceSecureContext(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

function detectPreferredAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const mime of PREFERRED_AUDIO_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // ignore unsupported probe errors
    }
  }
  return '';
}

function deriveAudioFilename(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'voice.m4a';
  if (lower.includes('ogg')) return 'voice.ogg';
  if (lower.includes('wav')) return 'voice.wav';
  return 'voice.webm';
}

function formatGetUserMediaError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return '麦克风权限未开启，请点击浏览器地址栏左侧权限图标允许访问麦克风后重试';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用的麦克风设备，请检查系统音频输入设置';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风正被其他应用占用或无法读取，请稍后重试';
  }
  if (name === 'OverconstrainedError') {
    return '当前麦克风不支持请求的音频参数，请重试';
  }
  return err instanceof Error && err.message ? err.message : '无法启动麦克风录音，请重试';
}

export function useVoiceInput(options: UseVoiceInputOptions): UseVoiceInputReturn {
  const speechCapabilities = useWorkspaceStore((s) => s.speechCapabilities);

  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const [activeEngine, setActiveEngine] = useState<VoiceInputEngine>('none');
  const [durationSec, setDurationSec] = useState(0);
  const [volumeLevel, setVolumeLevel] = useState(0);
  const [interimText, setInterimText] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onResultRef = useRef(options.onResult);
  const onErrorRef = useRef(options.onError);
  const languageRef = useRef(options.language);
  const promptRef = useRef(options.prompt);

  useEffect(() => {
    onResultRef.current = options.onResult;
    onErrorRef.current = options.onError;
    languageRef.current = options.language;
    promptRef.current = options.prompt;
  }, [options.onResult, options.onError, options.language, options.prompt]);

  const unmountedRef = useRef(false);
  const cancelledRef = useRef(false);
  const statusRef = useRef<VoiceInputStatus>('idle');
  const activeEngineRef = useRef<VoiceInputEngine>('none');

  // 服务端录音资源引用
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const lastMeterEmitRef = useRef(0);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  // 浏览器原生识别资源引用
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const browserFinalTextRef = useRef('');
  const browserInterimTextRef = useRef('');
  const browserErrorHandledRef = useRef(false);
  const browserPulseTimerRef = useRef<number | null>(null);

  // 计时器引用
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);

  const maxDurationSec = (() => {
    const raw = speechCapabilities?.maxDurationSec;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 10) {
      return Math.min(300, Math.round(raw));
    }
    return DEFAULT_MAX_DURATION_SEC;
  })();

  const hasMediaRecorder =
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';
  const hasBrowserSpeech = typeof window !== 'undefined' && Boolean(getSpeechRecognitionCtor());

  const engine: VoiceInputEngine = speechCapabilities?.serverEnabled
    ? hasMediaRecorder
      ? 'server'
      : hasBrowserSpeech
        ? 'browser'
        : 'server'
    : hasBrowserSpeech
      ? 'browser'
      : 'none';

  const providerLabel =
    speechCapabilities?.serverEnabled
      ? [speechCapabilities.providerName, speechCapabilities.model].filter(Boolean).join(' · ') ||
        '服务端转写'
      : hasBrowserSpeech
        ? '浏览器原生识别'
        : null;

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    if (!unmountedRef.current) {
      setStatus(next);
    }
  }, []);

  const reportError = useCallback((message: string) => {
    if (!unmountedRef.current) {
      setErrorMessage(message);
    }
    onErrorRef.current?.(message);
  }, []);

  const clearTimersAndMeters = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (meterRafRef.current !== null) {
      window.cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (browserPulseTimerRef.current !== null) {
      window.clearInterval(browserPulseTimerRef.current);
      browserPulseTimerRef.current = null;
    }
    analyserRef.current = null;
    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      void ctx.close().catch(() => {});
    }
    if (!unmountedRef.current) {
      setVolumeLevel(0);
    }
  }, []);

  const releaseMediaTracks = useCallback(() => {
    const stream = mediaStreamRef.current;
    mediaStreamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore track stop error
        }
      }
    }
  }, []);

  const cleanupAllResources = useCallback(
    (isCancel: boolean) => {
      if (isCancel) {
        cancelledRef.current = true;
      }
      clearTimersAndMeters();

      if (transcribeAbortRef.current) {
        transcribeAbortRef.current.abort();
        transcribeAbortRef.current = null;
      }

      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.ondataavailable = null;
          recorder.onerror = null;
          recorder.onstop = null;
          recorder.stop();
        } catch {
          // ignore
        }
      }
      chunksRef.current = [];
      releaseMediaTracks();

      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        try {
          recognition.onresult = null;
          recognition.onerror = null;
          recognition.onend = null;
          recognition.abort();
        } catch {
          // ignore
        }
      }
      browserFinalTextRef.current = '';
      browserInterimTextRef.current = '';
      activeEngineRef.current = 'none';

      if (!unmountedRef.current) {
        setActiveEngine('none');
        setDurationSec(0);
        setInterimText('');
      }
      updateStatus('idle');
    },
    [clearTimersAndMeters, releaseMediaTracks, updateStatus],
  );

  // 组件卸载时彻底释放麦克风轨道、AudioContext、识别器与定时器
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cleanupAllResources(true);
    };
  }, [cleanupAllResources]);

  const stop = useCallback(() => {
    if (statusRef.current !== 'recording') return;
    clearTimersAndMeters();

    if (activeEngineRef.current === 'server') {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          releaseMediaTracks();
          updateStatus('idle');
        }
      } else {
        releaseMediaTracks();
        updateStatus('idle');
      }
      return;
    }

    if (activeEngineRef.current === 'browser') {
      const recognition = recognitionRef.current;
      if (recognition) {
        try {
          recognition.stop();
        } catch {
          cleanupAllResources(false);
        }
      } else {
        updateStatus('idle');
      }
    }
  }, [clearTimersAndMeters, cleanupAllResources, releaseMediaTracks, updateStatus]);

  const cancel = useCallback(() => {
    cleanupAllResources(true);
  }, [cleanupAllResources]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  const startDurationTicker = useCallback(() => {
    startedAtRef.current = Date.now();
    setDurationSec(0);
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
    }
    timerRef.current = window.setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - startedAtRef.current) / 1000);
      if (!unmountedRef.current) {
        setDurationSec(Math.min(maxDurationSec, elapsedSec));
      }
      if (elapsedSec >= maxDurationSec) {
        stop();
      }
    }, 250);
  }, [maxDurationSec, stop]);

  const startVolumeMeter = useCallback((stream: MediaStream) => {
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      audioContextRef.current = ctx;
      analyserRef.current = analyser;
      const dataArray = new Uint8Array(analyser.fftSize);
      lastMeterEmitRef.current = 0;

      const sampleLoop = (ts: number) => {
        if (!analyserRef.current || statusRef.current !== 'recording') return;
        if (ts - lastMeterEmitRef.current >= 50) {
          lastMeterEmitRef.current = ts;
          analyserRef.current.getByteTimeDomainData(dataArray);
          let sumSq = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const normalized = (dataArray[i] - 128) / 128;
            sumSq += normalized * normalized;
          }
          const rms = Math.sqrt(sumSq / dataArray.length);
          const level = Math.min(1, Math.max(0, rms * 3.8));
          if (!unmountedRef.current) {
            setVolumeLevel(level);
          }
        }
        meterRafRef.current = window.requestAnimationFrame(sampleLoop);
      };

      meterRafRef.current = window.requestAnimationFrame(sampleLoop);
    } catch {
      // 音量采样失败不阻断录音主流程
    }
  }, []);

  const startServerRecording = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      reportError('当前浏览器不支持音频录制接口（MediaRecorder），请更换新版 Chrome / Edge / Safari');
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      reportError(formatGetUserMediaError(err));
      return;
    }

    if (unmountedRef.current || cancelledRef.current) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }

    const mimeType = detectPreferredAudioMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch (err) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      reportError(err instanceof Error ? `无法初始化录音器：${err.message}` : '无法初始化浏览器录音器');
      return;
    }

    mediaStreamRef.current = stream;
    mediaRecorderRef.current = recorder;
    chunksRef.current = [];
    activeEngineRef.current = 'server';
    setActiveEngine('server');
    setInterimText('');
    updateStatus('recording');

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };

    recorder.onerror = () => {
      cleanupAllResources(true);
      reportError('录音过程中发生异常，请重试');
    };

    recorder.onstop = () => {
      // 停止瞬间立即释放麦克风轨道，关闭浏览器红点指示灯
      clearTimersAndMeters();
      releaseMediaTracks();
      mediaRecorderRef.current = null;

      if (cancelledRef.current || unmountedRef.current) {
        chunksRef.current = [];
        activeEngineRef.current = 'none';
        if (!unmountedRef.current) {
          setActiveEngine('none');
          setDurationSec(0);
        }
        updateStatus('idle');
        return;
      }

      const finalMime = recorder.mimeType || mimeType || 'audio/webm';
      const audioBlob = new Blob(chunksRef.current, { type: finalMime });
      chunksRef.current = [];

      if (audioBlob.size < 200) {
        activeEngineRef.current = 'none';
        if (!unmountedRef.current) {
          setActiveEngine('none');
          setDurationSec(0);
        }
        updateStatus('idle');
        reportError('录音时间过短，未采集到有效语音');
        return;
      }

      if (
        speechCapabilities?.maxFileSizeBytes &&
        audioBlob.size > speechCapabilities.maxFileSizeBytes
      ) {
        activeEngineRef.current = 'none';
        if (!unmountedRef.current) {
          setActiveEngine('none');
          setDurationSec(0);
        }
        updateStatus('idle');
        reportError('录音文件超出服务端大小限制，请缩短单次录音时长');
        return;
      }

      updateStatus('transcribing');
      const abortController = new AbortController();
      transcribeAbortRef.current = abortController;

      void api
        .transcribeAudio(audioBlob, {
          filename: deriveAudioFilename(finalMime),
          language: languageRef.current || 'zh',
          ...(promptRef.current ? { prompt: promptRef.current } : {}),
          signal: abortController.signal,
        })
        .then((res) => {
          transcribeAbortRef.current = null;
          if (cancelledRef.current || unmountedRef.current) return;
          activeEngineRef.current = 'none';
          setActiveEngine('none');
          setDurationSec(0);
          updateStatus('idle');
          const text = (res.text ?? '').trim();
          if (text) {
            onResultRef.current(text);
          } else {
            reportError('未识别到清晰语音内容，请靠近麦克风重试');
          }
        })
        .catch((err: unknown) => {
          transcribeAbortRef.current = null;
          if (abortController.signal.aborted || cancelledRef.current || unmountedRef.current) {
            return;
          }
          activeEngineRef.current = 'none';
          setActiveEngine('none');
          setDurationSec(0);
          updateStatus('idle');
          if (err instanceof ApiClientError && err.status === 401) {
            reportError('请先登录后使用服务端语音转写功能');
            return;
          }
          reportError(err instanceof Error && err.message ? err.message : '语音转写失败，请稍后重试');
        });
    };

    try {
      recorder.start(250);
      startVolumeMeter(stream);
      startDurationTicker();
    } catch (err) {
      cleanupAllResources(true);
      reportError(err instanceof Error ? `启动录音失败：${err.message}` : '启动录音失败');
    }
  }, [
    cleanupAllResources,
    clearTimersAndMeters,
    releaseMediaTracks,
    reportError,
    speechCapabilities?.maxFileSizeBytes,
    startDurationTicker,
    startVolumeMeter,
    updateStatus,
  ]);

  const startBrowserSpeech = useCallback(() => {
    const SpeechCtor = getSpeechRecognitionCtor();
    if (!SpeechCtor) {
      reportError(
        '当前浏览器不支持原生语音识别，且站点尚未配置服务端语音转写模型；请使用 Chrome / Edge，或由管理员在后台配置 OpenAI 兼容语音转写模型',
      );
      return;
    }

    let recognition: BrowserSpeechRecognition;
    try {
      recognition = new SpeechCtor();
    } catch (err) {
      reportError(err instanceof Error ? err.message : '无法初始化浏览器原生语音识别');
      return;
    }

    recognition.lang = languageRef.current || 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognitionRef.current = recognition;
    browserFinalTextRef.current = '';
    browserInterimTextRef.current = '';
    browserErrorHandledRef.current = false;
    activeEngineRef.current = 'browser';
    setActiveEngine('browser');
    setInterimText('');
    updateStatus('recording');

    // 浏览器原生识别不额外占用 getUserMedia，使用柔和电平脉动提示监听中
    let pulsePhase = 0;
    browserPulseTimerRef.current = window.setInterval(() => {
      pulsePhase += 0.45;
      const base = browserInterimTextRef.current ? 0.55 : 0.22;
      const nextLevel = Math.min(0.95, Math.max(0.08, base + Math.sin(pulsePhase) * 0.2));
      if (!unmountedRef.current) {
        setVolumeLevel(nextLevel);
      }
    }, 120);

    recognition.onresult = (event: BrowserSpeechRecognitionEvent) => {
      let finalChunk = '';
      let interimChunk = '';
      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const transcript = res[0]?.transcript ?? '';
        if (res.isFinal) {
          finalChunk += transcript;
        } else {
          interimChunk += transcript;
        }
      }
      browserFinalTextRef.current = finalChunk;
      browserInterimTextRef.current = interimChunk;
      if (!unmountedRef.current) {
        setInterimText((finalChunk + interimChunk).trim());
        setVolumeLevel(0.78);
      }
    };

    recognition.onerror = (event: BrowserSpeechRecognitionErrorEvent) => {
      if (cancelledRef.current || unmountedRef.current) return;
      const code = event.error;
      if (code === 'aborted') return;
      browserErrorHandledRef.current = true;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        reportError('麦克风权限未开启，请点击浏览器地址栏左侧权限图标允许访问麦克风后重试');
      } else if (code === 'network') {
        reportError(
          '浏览器原生语音服务连接受阻（国内 Chrome 常见问题），建议管理员在后台配置 OpenAI 兼容语音转写模型',
        );
      } else if (code === 'audio-capture') {
        reportError('未检测到可用的麦克风设备，请检查系统音频输入设置');
      } else if (code === 'no-speech') {
        reportError('未检测到语音输入，请靠近麦克风重试');
      } else {
        reportError(`浏览器语音识别失败（${code || 'unknown'}），请重试`);
      }
    };

    recognition.onend = () => {
      clearTimersAndMeters();
      recognitionRef.current = null;
      activeEngineRef.current = 'none';
      const combined = (browserFinalTextRef.current + browserInterimTextRef.current).trim();
      browserFinalTextRef.current = '';
      browserInterimTextRef.current = '';

      if (!unmountedRef.current) {
        setActiveEngine('none');
        setDurationSec(0);
        setInterimText('');
      }
      updateStatus('idle');

      if (cancelledRef.current || unmountedRef.current) {
        return;
      }
      if (combined) {
        onResultRef.current(combined);
      } else if (!browserErrorHandledRef.current) {
        reportError('未识别到清晰语音内容，请靠近麦克风重试');
      }
    };

    try {
      recognition.start();
      startDurationTicker();
    } catch (err) {
      cleanupAllResources(true);
      reportError(err instanceof Error ? `启动浏览器语音识别失败：${err.message}` : '启动语音识别失败');
    }
  }, [cleanupAllResources, clearTimersAndMeters, reportError, startDurationTicker, updateStatus]);

  const start = useCallback(async () => {
    if (statusRef.current !== 'idle') return;
    setErrorMessage(null);
    cancelledRef.current = false;

    if (!isVoiceSecureContext()) {
      reportError('语音输入需要 HTTPS 安全连接或 localhost 本地访问，当前页面不支持调用麦克风');
      return;
    }

    if (speechCapabilities?.serverEnabled && hasMediaRecorder) {
      await startServerRecording();
      return;
    }

    if (getSpeechRecognitionCtor()) {
      startBrowserSpeech();
      return;
    }

    if (speechCapabilities?.serverEnabled) {
      reportError('当前浏览器不支持音频录制接口（MediaRecorder），请更换新版 Chrome / Edge / Safari');
      return;
    }

    reportError(
      '当前浏览器不支持原生语音识别，且站点尚未配置服务端语音转写模型；请使用 Chrome / Edge，或由管理员在后台配置 OpenAI 兼容语音转写模型',
    );
  }, [
    hasMediaRecorder,
    reportError,
    speechCapabilities?.serverEnabled,
    startBrowserSpeech,
    startServerRecording,
  ]);

  return {
    status,
    engine,
    activeEngine,
    isSupported: engine !== 'none',
    durationSec,
    maxDurationSec,
    volumeLevel,
    interimText,
    errorMessage,
    providerLabel,
    start,
    stop,
    cancel,
    clearError,
  };
}
