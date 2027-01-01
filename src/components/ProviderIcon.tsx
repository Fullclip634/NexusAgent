import { Globe } from 'lucide-react';
import type { ReactNode } from 'react';
import { useId } from 'react';
import {
  ANTIGRAVITY_DEFS,
  ANTIGRAVITY_GLYPH,
  BRAND_PATHS,
  HERMES_ICON_DATA_URI,
} from './icons/brandPaths';

/**
 * Brand glyphs for every model family, CLI, and API preset NexusAgent can talk to.
 * Icons are inlined (no network, CSP-safe) and keep their official geometry and
 * brand colors. Monochrome marks use `currentColor` so they follow the theme.
 */
export type ProviderIconKey =
  | 'claude'
  | 'anthropic'
  | 'claudecode'
  | 'openai'
  | 'codex'
  | 'gemini'
  | 'deepseek'
  | 'groq'
  | 'openrouter'
  | 'ollama'
  | 'lmstudio'
  | 'copilot'
  | 'opencode'
  | 'antigravity'
  | 'codebuddy'
  | 'cline'
  | 'kilo'
  | 'pi'
  | 'hermes'
  | 'cursor'
  | 'grok'
  | 'qwen'
  | 'mistral'
  | 'meta'
  | 'moonshot'
  | 'custom';

const CLI_ICONS: Record<string, ProviderIconKey> = {
  claude: 'claudecode',
  'claude-cli': 'claudecode',
  codex: 'codex',
  'codex-cli': 'codex',
  antigravity: 'antigravity',
  'antigravity-cli': 'antigravity',
  agy: 'antigravity',
  opencode: 'opencode',
  'opencode-cli': 'opencode',
  copilot: 'copilot',
  'copilot-cli': 'copilot',
  codebuddy: 'codebuddy',
  'codebuddy-cli': 'codebuddy',
  workbuddy: 'codebuddy',
  cline: 'cline',
  'cline-cli': 'cline',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  kilo: 'kilo',
  'kilo-cli': 'kilo',
  pi: 'pi',
  'pi-cli': 'pi',
  hermes: 'hermes',
  'hermes-cli': 'hermes',
  cursor: 'cursor',
  'cursor-cli': 'cursor',
  'cursor-agent': 'cursor',
  grok: 'grok',
  'grok-cli': 'grok',
  'grok-build': 'grok',
};

const PRESET_ICONS: Record<string, ProviderIconKey> = {
  deepseek: 'deepseek',
  openrouter: 'openrouter',
  groq: 'groq',
  ollama: 'ollama',
  lmstudio: 'lmstudio',
};

const MODEL_HINTS: Array<[RegExp, ProviderIconKey]> = [
  [/deepseek/i, 'deepseek'],
  [/claude|anthropic/i, 'claude'],
  [/gemini|gemma/i, 'gemini'],
  [/qwen|qwq|qvq/i, 'qwen'],
  [/mistral|mixtral|codestral|magistral|devstral/i, 'mistral'],
  [/llama|meta-?llama/i, 'meta'],
  [/moonshot|kimi/i, 'moonshot'],
  [/(^|[/:])gpt|chatgpt|(^|[/:])o[1-5](?:$|[-.])/i, 'openai'],
];

function presetIcon(preset?: string | null): ProviderIconKey | undefined {
  const key = (preset ?? '').trim().toLowerCase();
  return key ? PRESET_ICONS[key] : undefined;
}

function modelIcon(model?: string | null): ProviderIconKey | undefined {
  const value = (model ?? '').trim();
  if (!value) return undefined;
  for (const [pattern, icon] of MODEL_HINTS) {
    if (pattern.test(value)) return icon;
  }
  return undefined;
}

/**
 * Maps any provider id (CLI id, CLI tool key, API provider, or OpenAI-compatible
 * connection id), connection preset, or model id to the brand glyph that should
 * represent it.
 */
export function resolveProviderIcon(
  providerId?: string | null,
  options?: { preset?: string | null; model?: string | null },
): ProviderIconKey {
  const id = (providerId ?? '').trim().toLowerCase();
  const preset = presetIcon(options?.preset);
  const fromModel = modelIcon(options?.model);

  if (id) {
    const cliIcon = CLI_ICONS[id];
    if (cliIcon) return cliIcon;
    if (id === 'anthropic') return 'claude';
    if (id === 'openai') return 'openai';
    if (id === 'gemini') return 'gemini';
    if (id.startsWith('openai-compatible:')) {
      const suffix = id.slice('openai-compatible:'.length);
      return preset ?? presetIcon(suffix) ?? fromModel ?? 'custom';
    }
  }

  return preset ?? fromModel ?? 'custom';
}

const ANTIGRAVITY_SRC = (() => {
  const glyph = ANTIGRAVITY_GLYPH.replaceAll('__UID__', 'ag');
  const defs = ANTIGRAVITY_DEFS.replaceAll('__UID__', 'ag');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="27 27 82 83">${glyph}${defs}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
})();

interface GlyphProps {
  icon: ProviderIconKey;
  size: number;
  title?: string;
  className?: string;
}

function Svg({
  size,
  title,
  className,
  viewBox,
  children,
}: Omit<GlyphProps, 'icon'> & {
  viewBox: string;
  children: ReactNode;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={viewBox}
      width={size}
      height={size}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
      className={`block shrink-0 ${className ?? ''}`}
    >
      {children}
    </svg>
  );
}

function Glyph({ icon, size, title, className }: GlyphProps) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');

  switch (icon) {
    case 'claude':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#D97757" d={BRAND_PATHS.claude} />
        </Svg>
      );
    case 'claudecode':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#D97757" d={BRAND_PATHS.claudecode} />
        </Svg>
      );
    case 'anthropic':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.anthropic} />
        </Svg>
      );
    case 'openai':
    case 'codex':
      return (
        <Svg
          size={size}
          title={title}
          className={className}
          viewBox="29.487 29.964 121.035 119.954"
        >
          <path fill="currentColor" d={BRAND_PATHS.openai} />
        </Svg>
      );
    case 'gemini': {
      const gradientId = `pg-${uid}`;
      return (
        <Svg size={size} title={title} className={className} viewBox="210 0 52 52">
          <defs>
            <linearGradient
              id={gradientId}
              x1="214"
              y1="46"
              x2="258"
              y2="6"
              gradientUnits="userSpaceOnUse"
            >
              <stop stopColor="#439DDF" />
              <stop offset="0.524208" stopColor="#4F87ED" />
              <stop offset="0.781452" stopColor="#9476C5" />
              <stop offset="0.888252" stopColor="#BC688E" />
              <stop offset="1" stopColor="#D6645D" />
            </linearGradient>
          </defs>
          <path fill={`url(#${gradientId})`} d={BRAND_PATHS.geminiStar} />
        </Svg>
      );
    }
    case 'deepseek':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#5786FE" d={BRAND_PATHS.deepseek} />
        </Svg>
      );
    case 'groq':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 33 33">
          <path fill="#F43E01" d={BRAND_PATHS.groqBolt} />
        </Svg>
      );
    case 'openrouter':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.openrouter} />
        </Svg>
      );
    case 'ollama':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.ollama} />
        </Svg>
      );
    case 'lmstudio':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.lmstudio} />
        </Svg>
      );
    case 'copilot':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.githubcopilot} />
        </Svg>
      );
    case 'opencode':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.opencode} />
        </Svg>
      );
    case 'codebuddy':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#6C4DFF" d={BRAND_PATHS.codebuddy} />
        </Svg>
      );
    case 'cline':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.cline} />
        </Svg>
      );
    case 'kilo':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 100 100">
          <path fill="currentColor" d={BRAND_PATHS.kilo} />
        </Svg>
      );
    case 'pi':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 560 560">
          <path fill="currentColor" d={BRAND_PATHS.pi} />
        </Svg>
      );
    case 'hermes':
      return (
        <img
          src={HERMES_ICON_DATA_URI}
          width={size}
          height={size}
          alt={title ?? ''}
          aria-hidden={title ? undefined : true}
          draggable={false}
          className={`block shrink-0 select-none ${className ?? ''}`}
        />
      );
    case 'cursor':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.cursor} />
        </Svg>
      );
    case 'grok':
      // The xAI mark is a wide glyph (512 × 196); keep its aspect ratio so it
      // is letterboxed inside the square icon slot like the source artwork.
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 512 196">
          <path fill="currentColor" d={BRAND_PATHS.grok} />
        </Svg>
      );
    case 'qwen':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#6950EF" d={BRAND_PATHS.qwen} />
        </Svg>
      );
    case 'mistral':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#FA520F" d={BRAND_PATHS.mistralai} />
        </Svg>
      );
    case 'meta':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="#0467DF" d={BRAND_PATHS.meta} />
        </Svg>
      );
    case 'moonshot':
      return (
        <Svg size={size} title={title} className={className} viewBox="0 0 24 24">
          <path fill="currentColor" d={BRAND_PATHS.moonshotai} />
        </Svg>
      );
    case 'antigravity':
      return (
        <img
          src={ANTIGRAVITY_SRC}
          width={size}
          height={size}
          alt={title ?? ''}
          aria-hidden={title ? undefined : true}
          draggable={false}
          className={`block shrink-0 select-none ${className ?? ''}`}
        />
      );
    default:
      return (
        <Globe
          size={size}
          strokeWidth={2}
          aria-hidden={title ? undefined : true}
          aria-label={title}
          role={title ? 'img' : undefined}
          className={`block shrink-0 ${className ?? ''}`}
        />
      );
  }
}

export interface ProviderIconProps {
  /** Provider id, CLI id, CLI tool key, or connection id. */
  providerId?: string | null;
  /** Connection preset key (`deepseek`, `openrouter`, `groq`, `ollama`, `lmstudio`). */
  preset?: string | null;
  /** Model id, used to infer a family for custom OpenAI-compatible endpoints. */
  model?: string | null;
  /** Explicit glyph override; skips resolution. */
  icon?: ProviderIconKey;
  /** Glyph size in pixels. */
  size?: number;
  className?: string;
  /** Accessible name. Omit when the icon sits next to a visible label. */
  title?: string;
}

export function ProviderIcon({
  providerId,
  preset,
  model,
  icon,
  size = 16,
  className,
  title,
}: ProviderIconProps) {
  const resolved = icon ?? resolveProviderIcon(providerId, { preset, model });
  return <Glyph icon={resolved} size={size} title={title} className={className} />;
}

export interface ProviderBadgeProps extends Omit<ProviderIconProps, 'title' | 'className'> {
  /** Tile size in pixels. */
  size?: number;
  className?: string;
  /** Accessible name; the badge is decorative when omitted. */
  title?: string;
}

/**
 * Brand glyph inside a neutral tile. The tile keeps colorful and monochrome marks
 * aligned and legible on both themes.
 */
export function ProviderBadge({
  size = 24,
  className,
  title,
  ...iconProps
}: ProviderBadgeProps) {
  const glyphSize = Math.max(10, Math.round(size * 0.62));
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-[24%] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] ${
        className ?? ''
      }`}
      style={{ width: size, height: size }}
      title={title}
      aria-hidden={title ? undefined : true}
    >
      <ProviderIcon {...iconProps} size={glyphSize} title={title} />
    </span>
  );
}
