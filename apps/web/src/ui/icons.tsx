/**
 * Los iconos del producto, en un solo sitio.
 *
 * Va en paralelo a `labels.ts`: allí se decide cómo se llama cada cosa, aquí con qué forma se
 * reconoce. Tenerlo junto es lo que evita que «trabajando» sea un reloj en una pantalla y una
 * flecha en otra.
 *
 * Dos reglas:
 *   · un icono nunca va solo si no lleva su propia etiqueta accesible: acompaña al texto, no lo
 *     sustituye;
 *   · un estado se distingue por **forma**, no sólo por color. Quien no separa el verde del rojo
 *     tiene que poder operar esto igual, y por eso el punto de los distintivos pasó a ser un
 *     icono con silueta propia.
 *
 * Se importa icono a icono a propósito (ADR-008): el paquete trae miles y sólo deben viajar los
 * que se usan.
 */
import type { JSX } from 'react';
import {
  Asterisk, AtSign, Fingerprint, PanelLeft, Handshake, KeyRound, Lock, NotebookPen, Reply, ScrollText, UserPlus,
  Activity, Ban, Bell, BellDot, BellOff, BellRing, Boxes, Cable, ChevronDown, ChevronLeft,
  ChevronRight, ChevronUp, Cpu, ChevronsDown, Check, CircleCheck, CircleHelp, CircleSlash,
  CircleStop, CircleX, Clock, Copy, Download, ExternalLink, Eye, FolderOpen, Gauge, GitFork,
  History, Hourglass, Inbox, ListChecks, LoaderCircle, LogOut, Maximize2, MessageSquare,
  Minimize2, Paperclip, Pencil, Plus, RotateCcw, Search, SendHorizontal, Server, Shield,
  ShieldAlert, ShieldCheck, ShieldOff, Sparkles, SquareTerminal, Timer, TimerOff, TriangleAlert,
  Wrench, X, Zap, Braces, Folder, Info, OctagonAlert, Trash2, CheckCheck, Smartphone, Webhook,
  Bot, ArrowDown, ArrowLeft, ArrowUp, Ellipsis, FileText, Globe, Image, MessagesSquare, Monitor,
  Moon, Quote, Square, Sun, Users, createLucideIcon, type LucideIcon, Undo2, WandSparkles,
  Clapperboard, FileVideo, Ghost, Link2Off, Megaphone, MessageCircle, Mic, Phone, QrCode, Sticker,
} from 'lucide-react';
import type { AlertImportance, AlertOriginKind, PermissionProfile, RunStatus, WhatsappChat, WhatsappLinkState, WhatsappMessage } from '@jarvis/contracts';
import type { StepClass } from './activity.js';

export type { LucideIcon };

/** El globo con el teléfono dentro: el de siempre se confunde con Sesiones cuando no hay rótulo al lado. */
const Whatsapp = createLucideIcon('whatsapp', [
  ['path', { d: 'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719', key: 'globo' }],
  ['path', { d: 'M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384', transform: 'translate(6.6 6.6) scale(0.45)', strokeWidth: '3.6', key: 'telefono' }],
]);

/**
 * Un icono decorativo: acompaña a un texto que ya dice lo que hay que saber, así que se esconde
 * de los lectores de pantalla en vez de repetirlo.
 */
export function Glyph({ icon: Icon, size = 15, className }: {
  icon: LucideIcon;
  size?: number;
  className?: string;
}): JSX.Element {
  return (
    <Icon
      size={size}
      strokeWidth={2}
      aria-hidden="true"
      focusable={false}
      className={className}
      style={{ flex: '0 0 auto' }}
    />
  );
}

/** Estado de un trabajo. La forma distingue lo que el color sólo insinúa. */
export const RUN_STATUS_ICON: Record<RunStatus, LucideIcon> = {
  queued: Clock,
  preparing: Wrench,
  running: LoaderCircle,
  waiting: Hourglass,
  cancelling: CircleSlash,
  completed: CircleCheck,
  failed: CircleX,
  cancelled: Ban,
  timed_out: TimerOff,
};

/** Qué puede hacer el agente: mirar, escribir, o cualquier cosa. */
export const PERMISSION_ICON: Record<PermissionProfile, LucideIcon> = {
  safe: Eye,
  auto: Pencil,
  yolo: Zap,
};

/** Salud por salto. */
export const HEALTH_ICON: Record<string, LucideIcon> = {
  ok: CircleCheck,
  stale: Clock,
  degraded: TriangleAlert,
  failed: CircleX,
  unknown: CircleHelp,
};

/** Qué clase de paso dio el agente. La misma forma en la cinta, en la lista y en su leyenda. */
export const STEP_ICON: Record<StepClass, LucideIcon> = {
  read: FileText,
  edit: Pencil,
  run: SquareTerminal,
  web: Globe,
  agent: Bot,
  other: Wrench,
  think: Ellipsis,
};

/** Las secciones. En el móvil son lo único que se ve antes que el texto. */
export const NAV_ICON = {
  sessions: MessageSquare,
  runs: ListChecks,
  room: Users,
  terminal: SquareTerminal,
  whatsapp: Whatsapp,
  /** Lo que no deja rastro. */
  quick: Ghost,
  health: Shield,
  alerts: Bell,
} as const;

/**
 * El escudo de arriba, que es la puerta a Salud.
 *
 * Cambia de forma además de color: con el escudo tachado o con la exclamación se sabe que algo
 * pasa sin distinguir el verde del ámbar.
 */
export const SHIELD_ICON = {
  ok: ShieldCheck,
  warn: ShieldAlert,
  danger: ShieldAlert,
  insecure: ShieldOff,
  neutral: Shield,
} as const;

/**
 * La campana de arriba, junto al escudo: la puerta a Alertas.
 *
 * Igual que el escudo, cambia de forma además de color: tachada si no hay nada pendiente que
 * mirar, con punto si hay algo sin leer y sonando si lo sin leer es alto o crítico.
 */
export const BELL_ICON = {
  idle: Bell,
  unread: BellDot,
  ringing: BellRing,
  off: BellOff,
} as const;

/**
 * La importancia de una alerta, con silueta propia en cada nivel: un octógono para lo crítico y
 * un triángulo para lo alto se distinguen sin ver el rojo ni el ámbar.
 */
export const IMPORTANCE_ICON: Record<AlertImportance, LucideIcon> = {
  low: Info,
  normal: Bell,
  high: TriangleAlert,
  critical: OctagonAlert,
};

/** De dónde vino: alguien con la clave, o Jarvis mismo. */
export const ALERT_ORIGIN_ICON: Record<AlertOriginKind, LucideIcon> = {
  api: Webhook,
  jarvis: Bot,
};

/** Cada agente con su forma: en una lista de sesiones se distinguen sin leer el nombre. */
export const PROVIDER_ICON: Record<string, LucideIcon> = {
  claude: Asterisk,
  codex: Braces,
  opencode: Boxes,
};

/** Formas sueltas que aparecen en cabeceras y filas de datos. */
export const STATUS_ICON = {
  clock: Clock,
  activity: Activity,
  gauge: Gauge,
  message: MessageSquare,
  host: Server,
  folder: FolderOpen,
  folderClosed: Folder,
  model: Cpu,
} as const;

/** Acciones. Siempre junto a su palabra: un botón que sólo es un dibujo se adivina, no se lee. */
export const ACTION_ICON = {
  send: SendHorizontal,
  search: Search,
  info: Info,
  stop: CircleStop,
  retry: RotateCcw,
  copy: Copy,
  fork: GitFork,
  connect: Cable,
  approve: Check,
  reject: X,
  logout: LogOut,
  attach: Paperclip,
  open: FolderOpen,
  session: History,
  timer: Timer,
  empty: Inbox,
  error: TriangleAlert,
  insecure: ShieldOff,
  chevron: ChevronRight,
  collapse: ChevronLeft,
  external: ExternalLink,
  new: Plus,
  message: MessageSquare,
  rename: Pencil,
  fullscreen: Maximize2,
  exitFullscreen: Minimize2,
  scrollUp: ChevronUp,
  scrollDown: ChevronDown,
  scrollEnd: ChevronsDown,
  /** Llevarse lo que se está mirando: el artifact se arma en el navegador y se guarda. */
  download: Download,
  remove: Trash2,
  markRead: CheckCheck,
  device: Smartphone,
  fingerprint: Fingerprint,
  test: SendHorizontal,
  back: ArrowLeft,
  more: Ellipsis,
  submit: ArrowUp,
  latest: ArrowDown,
  halt: Square,
  image: Image,
  /** Ver un vídeo o escuchar un audio. */
  media: Clapperboard,
  /** Las herramientas de Jarvis que se le piden al agente. */
  tools: Wrench,
  phrases: Quote,
  /** Hablar en vez de escribir. */
  dictate: Mic,
  reply: Reply,
  mention: AtSign,
  addMember: UserPlus,
  key: KeyRound,
  private: Lock,
  rules: ScrollText,
  context: NotebookPen,
  agreements: Handshake,
  aside: MessagesSquare,
  /** Lo que hace una IA a petición: buscar, y poner nombre u ordenar un texto. */
  aiSearch: Sparkles,
  sidebar: PanelLeft,
  aiWrite: WandSparkles,
  undo: Undo2,
  qr: QrCode,
  call: Phone,
  themeAuto: Monitor,
  themeLight: Sun,
  themeDark: Moon,
} as const;

/** WhatsApp: con quién es el chat, cómo está la cuenta y qué trae un mensaje. */
export const WHATSAPP_ICON: Record<WhatsappChat['kind'], LucideIcon> = { person: MessageCircle, group: Users, channel: Megaphone };
export const WHATSAPP_STATE_ICON: Record<WhatsappLinkState, LucideIcon> = { linked: CircleCheck, connecting: LoaderCircle, offline: TriangleAlert, unlinked: Link2Off };
export const WHATSAPP_MEDIA_ICON: Record<NonNullable<WhatsappMessage['media']>['kind'], LucideIcon> = {
  image: Image, video: FileVideo, audio: Mic, document: FileText, sticker: Sticker, other: Paperclip,
};
