import * as Utils from '@/lib/utils';
import * as Accordion from '@/components/ui/accordion';
import * as Avatar from '@/components/ui/avatar';
import * as Badge from '@/components/ui/badge';
import * as Button from '@/components/ui/button';
import * as Card from '@/components/ui/card';
import * as Checkbox from '@/components/ui/checkbox';
import * as Command from '@/components/ui/command';
import * as Dialog from '@/components/ui/dialog';
import * as Drawer from '@/components/ui/drawer';
import * as DropdownMenu from '@/components/ui/dropdown-menu';
import * as Input from '@/components/ui/input';
import * as Label from '@/components/ui/label';
import * as Popover from '@/components/ui/popover';
import * as Progress from '@/components/ui/progress';
import * as ScrollArea from '@/components/ui/scroll-area';
import * as Select from '@/components/ui/select';
import * as Separator from '@/components/ui/separator';
import * as Sheet from '@/components/ui/sheet';
import * as Skeleton from '@/components/ui/skeleton';
import * as Slider from '@/components/ui/slider';
import * as Sonner from '@/components/ui/sonner';
import * as Switch from '@/components/ui/switch';
import * as Table from '@/components/ui/table';
import * as Tabs from '@/components/ui/tabs';
import * as Textarea from '@/components/ui/textarea';
import * as Tooltip from '@/components/ui/tooltip';
import * as MotionAnimatedBackground from '@/components/motion/animated-background';
import * as MotionBentoGrid from '@/components/motion/bento-grid';
import * as MotionBlurFade from '@/components/motion/blur-fade';
import * as MotionBorderBeam from '@/components/motion/border-beam';
import * as MotionDock from '@/components/motion/dock';
import * as MotionDotPattern from '@/components/motion/dot-pattern';
import * as MotionGridPattern from '@/components/motion/grid-pattern';
import * as MotionMagicCard from '@/components/motion/magic-card';
import * as MotionMarquee from '@/components/motion/marquee';
import * as MotionNumberTicker from '@/components/motion/number-ticker';
import * as MotionShimmerButton from '@/components/motion/shimmer-button';
import * as MotionTextEffect from '@/components/motion/text-effect';
import * as MotionTextureCard from '@/components/motion/texture-card';
import * as MotionTilt from '@/components/motion/tilt';

declare global {
  interface Window {
    __SNAP_UI__: Record<string, unknown>;
  }
}

window.__SNAP_UI__ = {
  'lib/utils': Utils,
  'components/ui/accordion': Accordion,
  'components/ui/avatar': Avatar,
  'components/ui/badge': Badge,
  'components/ui/button': Button,
  'components/ui/card': Card,
  'components/ui/checkbox': Checkbox,
  'components/ui/command': Command,
  'components/ui/dialog': Dialog,
  'components/ui/drawer': Drawer,
  'components/ui/dropdown-menu': DropdownMenu,
  'components/ui/input': Input,
  'components/ui/label': Label,
  'components/ui/popover': Popover,
  'components/ui/progress': Progress,
  'components/ui/scroll-area': ScrollArea,
  'components/ui/select': Select,
  'components/ui/separator': Separator,
  'components/ui/sheet': Sheet,
  'components/ui/skeleton': Skeleton,
  'components/ui/slider': Slider,
  'components/ui/sonner': Sonner,
  'components/ui/switch': Switch,
  'components/ui/table': Table,
  'components/ui/tabs': Tabs,
  'components/ui/textarea': Textarea,
  'components/ui/tooltip': Tooltip,
  'components/motion/animated-background': MotionAnimatedBackground,
  'components/motion/bento-grid': MotionBentoGrid,
  'components/motion/blur-fade': MotionBlurFade,
  'components/motion/border-beam': MotionBorderBeam,
  'components/motion/dock': MotionDock,
  'components/motion/dot-pattern': MotionDotPattern,
  'components/motion/grid-pattern': MotionGridPattern,
  'components/motion/magic-card': MotionMagicCard,
  'components/motion/marquee': MotionMarquee,
  'components/motion/number-ticker': MotionNumberTicker,
  'components/motion/shimmer-button': MotionShimmerButton,
  'components/motion/text-effect': MotionTextEffect,
  'components/motion/texture-card': MotionTextureCard,
  'components/motion/tilt': MotionTilt,
};
