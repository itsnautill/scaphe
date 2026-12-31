<script lang="ts">
  // Lucide outline icons, imported one file at a time so the bundle carries only the icons Scaphe uses.
  import Sun from 'lucide-svelte/icons/sun';
  import CalendarDays from 'lucide-svelte/icons/calendar-days';
  import CalendarClock from 'lucide-svelte/icons/calendar-clock';
  import CalendarRange from 'lucide-svelte/icons/calendar-range';
  import SquareCheck from 'lucide-svelte/icons/square-check';
  import Timer from 'lucide-svelte/icons/timer';
  import Settings from 'lucide-svelte/icons/settings';
  import ChevronLeft from 'lucide-svelte/icons/chevron-left';
  import ChevronRight from 'lucide-svelte/icons/chevron-right';
  import ChevronDown from 'lucide-svelte/icons/chevron-down';
  import ChevronUp from 'lucide-svelte/icons/chevron-up';
  import Plus from 'lucide-svelte/icons/plus';
  import Minus from 'lucide-svelte/icons/minus';
  import X from 'lucide-svelte/icons/x';
  import Check from 'lucide-svelte/icons/check';
  import Search from 'lucide-svelte/icons/search';
  import Undo2 from 'lucide-svelte/icons/undo-2';
  import Redo2 from 'lucide-svelte/icons/redo-2';
  import Copy from 'lucide-svelte/icons/copy';
  import ClipboardPaste from 'lucide-svelte/icons/clipboard-paste';
  import Trash2 from 'lucide-svelte/icons/trash-2';
  import SquarePen from 'lucide-svelte/icons/square-pen';
  import Paintbrush from 'lucide-svelte/icons/paintbrush';
  import Grid2x2 from 'lucide-svelte/icons/grid-2x2';
  import Columns2 from 'lucide-svelte/icons/columns-2';
  import List from 'lucide-svelte/icons/list';
  import Clock from 'lucide-svelte/icons/clock';
  import Bell from 'lucide-svelte/icons/bell';
  import BellOff from 'lucide-svelte/icons/bell-off';
  import VolumeX from 'lucide-svelte/icons/volume-x';
  import Download from 'lucide-svelte/icons/download';
  import Upload from 'lucide-svelte/icons/upload';
  import Printer from 'lucide-svelte/icons/printer';
  import Image from 'lucide-svelte/icons/image';
  import FileText from 'lucide-svelte/icons/file-text';
  import Ellipsis from 'lucide-svelte/icons/ellipsis';
  import TriangleAlert from 'lucide-svelte/icons/triangle-alert';
  import CircleAlert from 'lucide-svelte/icons/circle-alert';
  import Info from 'lucide-svelte/icons/info';
  import Move from 'lucide-svelte/icons/move';
  import ArrowUp from 'lucide-svelte/icons/arrow-up';
  import ArrowDown from 'lucide-svelte/icons/arrow-down';
  import ArrowLeft from 'lucide-svelte/icons/arrow-left';
  import ArrowRight from 'lucide-svelte/icons/arrow-right';
  import Play from 'lucide-svelte/icons/play';
  import Pause from 'lucide-svelte/icons/pause';
  import SkipForward from 'lucide-svelte/icons/skip-forward';
  import RotateCcw from 'lucide-svelte/icons/rotate-ccw';
  import Coffee from 'lucide-svelte/icons/coffee';
  import Leaf from 'lucide-svelte/icons/leaf';
  import Sparkles from 'lucide-svelte/icons/sparkles';
  import ExternalLink from 'lucide-svelte/icons/external-link';
  import Eye from 'lucide-svelte/icons/eye';
  import EyeOff from 'lucide-svelte/icons/eye-off';
  import Moon from 'lucide-svelte/icons/moon';
  import Palette from 'lucide-svelte/icons/palette';
  import Database from 'lucide-svelte/icons/database';
  import Keyboard from 'lucide-svelte/icons/keyboard';
  import Inbox from 'lucide-svelte/icons/inbox';
  import Archive from 'lucide-svelte/icons/archive';
  import ArrowLeftRight from 'lucide-svelte/icons/arrow-left-right';
  import Repeat from 'lucide-svelte/icons/repeat';
  import Flag from 'lucide-svelte/icons/flag';
  import Link from 'lucide-svelte/icons/link';
  import BookOpen from 'lucide-svelte/icons/book-open';
  import CircleCheck from 'lucide-svelte/icons/circle-check';
  import Circle from 'lucide-svelte/icons/circle';
  import CircleQuestionMark from 'lucide-svelte/icons/circle-question-mark';
  import House from 'lucide-svelte/icons/house';
  import Maximize2 from 'lucide-svelte/icons/maximize-2';
  import CornerDownRight from 'lucide-svelte/icons/corner-down-right';
  import Tag from 'lucide-svelte/icons/tag';
  import Funnel from 'lucide-svelte/icons/funnel';
  import Calculator from 'lucide-svelte/icons/calculator';
  import Book from 'lucide-svelte/icons/book';
  import Languages from 'lucide-svelte/icons/languages';
  import Atom from 'lucide-svelte/icons/atom';
  import FlaskConical from 'lucide-svelte/icons/flask-conical';
  import Landmark from 'lucide-svelte/icons/landmark';
  import Globe from 'lucide-svelte/icons/globe';
  import Code from 'lucide-svelte/icons/code';
  import Music from 'lucide-svelte/icons/music';
  import Volleyball from 'lucide-svelte/icons/volleyball';
  import Pencil from 'lucide-svelte/icons/pencil';
  import Star from 'lucide-svelte/icons/star';
  import Compass from 'lucide-svelte/icons/compass';
  import Heart from 'lucide-svelte/icons/heart';
  import Briefcase from 'lucide-svelte/icons/briefcase';
  import Scissors from 'lucide-svelte/icons/scissors';
  import TextSelect from 'lucide-svelte/icons/text-select';
  import ClipboardCopy from 'lucide-svelte/icons/clipboard-copy';

  interface Props {
    name: string;
    size?: number;
    strokeWidth?: number;
    class?: string;
    title?: string;
  }

  // 18px is the standard control size. Navigation uses 20px. Inline glyphs inside dense timetable cells use 12-16px.
  let { name, size = 18, strokeWidth = 1.9, class: className = '', title = '' }: Props = $props();

  // App icon names stay stable; each maps to one outline Lucide icon.
  const icons: Record<string, any> = {
    today: Sun,
    calendar: CalendarDays,
    'calendar-clock': CalendarClock,
    month: CalendarRange,
    tasks: SquareCheck,
    focus: Timer,
    settings: Settings,
    'chevron-left': ChevronLeft,
    'chevron-right': ChevronRight,
    'chevron-down': ChevronDown,
    'chevron-up': ChevronUp,
    plus: Plus,
    minus: Minus,
    x: X,
    check: Check,
    search: Search,
    undo: Undo2,
    redo: Redo2,
    copy: Copy,
    paste: ClipboardPaste,
    trash: Trash2,
    edit: SquarePen,
    paintbrush: Paintbrush,
    grid: Grid2x2,
    columns: Columns2,
    list: List,
    clock: Clock,
    bell: Bell,
    'bell-off': BellOff,
    'volume-x': VolumeX,
    download: Download,
    upload: Upload,
    printer: Printer,
    image: Image,
    file: FileText,
    more: Ellipsis,
    'alert-triangle': TriangleAlert,
    'alert-circle': CircleAlert,
    info: Info,
    move: Move,
    'arrow-up': ArrowUp,
    'arrow-down': ArrowDown,
    'arrow-left': ArrowLeft,
    'arrow-right': ArrowRight,
    play: Play,
    pause: Pause,
    'skip-forward': SkipForward,
    'rotate-ccw': RotateCcw,
    coffee: Coffee,
    leaf: Leaf,
    sparkles: Sparkles,
    'external-link': ExternalLink,
    eye: Eye,
    'eye-off': EyeOff,
    moon: Moon,
    palette: Palette,
    database: Database,
    keyboard: Keyboard,
    tray: Inbox,
    archive: Archive,
    swap: ArrowLeftRight,
    repeat: Repeat,
    flag: Flag,
    link: Link,
    'book-open': BookOpen,
    'check-circle': CircleCheck,
    circle: Circle,
    'circle-question-mark': CircleQuestionMark,
    home: House,
    maximize: Maximize2,
    'corner-down-right': CornerDownRight,
    tag: Tag,
    filter: Funnel,
    calculator: Calculator,
    book: Book,
    language: Languages,
    atom: Atom,
    flask: FlaskConical,
    landmark: Landmark,
    globe: Globe,
    code: Code,
    music: Music,
    art: Palette,
    sport: Volleyball,
    pencil: Pencil,
    star: Star,
    compass: Compass,
    heart: Heart,
    briefcase: Briefcase,
    scissors: Scissors,
    'text-select': TextSelect,
    'clipboard-copy': ClipboardCopy
  };

  const IconComponent = $derived(icons[name] ?? Circle);
</script>

<IconComponent
  {size}
  {strokeWidth}
  class={className}
  color="currentColor"
  aria-hidden={title ? undefined : 'true'}
  aria-label={title || undefined}
  role={title ? 'img' : undefined}
/>
