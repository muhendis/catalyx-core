// Icons: Lucide (https://lucide.dev, ISC licence), bundled at build time from the npm package
// `lucide-react` (D72). No icon font, no CDN: the running page loads nothing from the internet. Named
// imports only, so the build keeps just the icons listed here. The rest of the app imports icons from
// this file under our own names, never from `lucide-react`: one place sets the size and line weight.
// Product logos (Keycloak, Kubernetes, …) are in logos.tsx.
import {
  Activity,
  AppWindow,
  ArrowRight,
  Bot,
  Box,
  ChartColumn,
  Check,
  ChevronRight,
  Clock,
  Code,
  Copy,
  Database,
  Download,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Hexagon,
  History,
  House,
  KeyRound,
  Layers,
  Link,
  Lock,
  LogOut,
  MessageSquare,
  Minus,
  Moon,
  Network,
  NotebookText,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Server,
  Shield,
  Sparkles,
  SlidersHorizontal,
  SquareTerminal,
  Sun,
  Tag,
  TriangleAlert,
  User,
  Search,
  Users,
  Waypoints,
  Workflow,
  X,
  type LucideIcon,
  type LucideProps,
} from "lucide-react";

/** Every icon: 18px unless `width`/`height` (or CSS) say otherwise, one line weight for the whole UI. */
export const ICON_SIZE = 18;
export const ICON_STROKE = 1.75;

export type IconProps = LucideProps;

function icon(Lucide: LucideIcon) {
  const Icon = (props: IconProps) => <Lucide size={ICON_SIZE} strokeWidth={ICON_STROKE} {...props} />;
  Icon.displayName = Lucide.displayName;
  return Icon;
}

export const ActivityIcon = icon(Activity);
export const AlertIcon = icon(TriangleAlert);
export const ArrowRightIcon = icon(ArrowRight);
export const BotIcon = icon(Bot);
export const BoxIcon = icon(Box);
export const ChartIcon = icon(ChartColumn);
export const ChatIcon = icon(MessageSquare);
export const CheckIcon = icon(Check);
/** Points right; `.rot` turns it down for an open row. */
export const ChevronIcon = icon(ChevronRight);
export const ClockIcon = icon(Clock);
export const CloseIcon = icon(X);
export const CodeIcon = icon(Code);
export const CommitIcon = icon(GitCommitHorizontal);
export const CopyIcon = icon(Copy);
export const DatabaseIcon = icon(Database);
export const DownloadIcon = icon(Download);
export const ExternalIcon = icon(ExternalLink);
export const GitBranchIcon = icon(GitBranch);
export const HexIcon = icon(Hexagon);
export const HistoryIcon = icon(History);
export const HomeIcon = icon(House);
export const KeyIcon = icon(KeyRound);
export const LayersIcon = icon(Layers);
export const LinkIcon = icon(Link);
export const LockIcon = icon(Lock);
export const LogOutIcon = icon(LogOut);
export const SearchIcon = icon(Search);
export const MergeIcon = icon(GitMerge);
export const MinusIcon = icon(Minus);
export const MoonIcon = icon(Moon);
/** Systems: one part on top, wired to two below. */
export const NetworkIcon = icon(Network);
export const NotebookIcon = icon(NotebookText);
export const PlayIcon = icon(Play);
export const PlugIcon = icon(Plug);
export const PlusIcon = icon(Plus);
export const RefreshIcon = icon(RefreshCw);
export const SendIcon = icon(Send);
export const ServerIcon = icon(Server);
export const SettingsIcon = icon(SlidersHorizontal);
export const ShieldIcon = icon(Shield);
/** Deployments: Gen AI (an LLM on vLLM). */
export const SparklesIcon = icon(Sparkles);
export const SunIcon = icon(Sun);
export const TagIcon = icon(Tag);
export const UserIcon = icon(User);
export const UsersIcon = icon(Users);
export const WindowIcon = icon(AppWindow);
export const WorkspaceIcon = icon(SquareTerminal);
/** Stand-ins in logos.tsx for products without a logo we may bundle: a model gateway, a pipeline platform. */
export const RoutesIcon = icon(Waypoints);
export const WorkflowIcon = icon(Workflow);

/** The Catalyx mark: a dark tile with an open ring around a red core. Our own; not the Vodafone logo. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="0.5" y="0.5" width="31" height="31" rx="8.5" fill="#25282B" stroke="rgba(255,255,255,0.16)" />
      <path d="M20.95 11.05A7 7 0 1 0 20.95 20.95" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <circle cx="16" cy="16" r="2.6" fill="#E60000" />
    </svg>
  );
}
