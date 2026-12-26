import { useEffect, useState } from "react";

export interface ProviderIcon {
  label: string;
  logo?: string;
  fallback?: string;
}

const MODELS_DEV = "https://models.dev/logos";

const MODELS_DEV_PLACEHOLDER_MARK = "M9.8132 15.9038";

export function isPlaceholderLogo(svg: string): boolean {
  return svg.includes(MODELS_DEV_PLACEHOLDER_MARK);
}

const bundled = (slug: string) => new URL(`./logos/${slug}.svg`, import.meta.url).href;

export const providerIcons: Record<string, ProviderIcon> = {
  grok: { label: "xAI", logo: `${MODELS_DEV}/xai.svg`, fallback: bundled("xai") },
  openai: { label: "OpenAI", logo: `${MODELS_DEV}/openai.svg`, fallback: bundled("openai") },
  google: { label: "Google", logo: `${MODELS_DEV}/google.svg`, fallback: bundled("google") },
  anthropic: { label: "Anthropic", logo: `${MODELS_DEV}/anthropic.svg`, fallback: bundled("anthropic") },
  mistral: { label: "Mistral", logo: `${MODELS_DEV}/mistral.svg`, fallback: bundled("mistral") },
  elevenlabs: { label: "ElevenLabs", logo: `${MODELS_DEV}/elevenlabs.svg` },
  deepgram: { label: "Deepgram", logo: `${MODELS_DEV}/deepgram.svg` },
  cartesia: { label: "Cartesia", logo: `${MODELS_DEV}/cartesia.svg` },
  openrouter: { label: "OpenRouter", logo: `${MODELS_DEV}/openrouter.svg` },
  sarvam: { label: "Sarvam AI", logo: "https://assets.sarvam.ai/assets/brand/logos/sarvam-logo-black.svg" },
  vercel: { label: "Vercel AI Gateway", logo: `${MODELS_DEV}/vercel.svg` },
};

export function providerIcon(icons: Record<string, ProviderIcon>, provider: string): ProviderIcon {
  return icons[provider] ?? { label: provider };
}

export type LogoFetch = (url: string) => Promise<{ ok: boolean; text: () => Promise<string> }>;

const checked = new Map<string, Promise<boolean>>();

export function runtimeLogoUsable(url: string, fetcher: LogoFetch = (u) => fetch(u)): Promise<boolean> {
  let result = checked.get(url);
  if (result === undefined) {
    result = fetcher(url)
      .then(async (response) => response.ok && !isPlaceholderLogo(await response.text()))
      .catch(() => false);
    checked.set(url, result);
  }
  return result;
}

export function resetLogoChecks(): void {
  checked.clear();
}

export async function resolveLogo(
  entry: ProviderIcon,
  failed: ReadonlySet<string> = new Set(),
  fetcher?: LogoFetch,
): Promise<string | undefined> {
  if (entry.logo !== undefined && !failed.has(entry.logo) && (await runtimeLogoUsable(entry.logo, fetcher))) return entry.logo;
  if (entry.fallback !== undefined && !failed.has(entry.fallback)) return entry.fallback;
  return undefined;
}

export function ProviderMark({ entry }: { entry: ProviderIcon }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [src, setSrc] = useState<string | undefined>();
  const [resolved, setResolved] = useState(false);
  const { logo, fallback } = entry;
  useEffect(() => {
    let live = true;
    setResolved(false);
    void resolveLogo({ label: "", logo, fallback }, failed).then((next) => {
      if (!live) return;
      setSrc(next);
      setResolved(true);
    });
    return () => {
      live = false;
    };
  }, [logo, fallback, failed]);
  if (!resolved) return <span className="rp-monogram" data-pending />;
  if (src === undefined) return <span className="rp-monogram">{entry.label.slice(0, 1).toUpperCase()}</span>;
  return (
    <img
      className="rp-logo"
      src={src}
      data-source={src === entry.logo ? "runtime" : "bundled"}
      alt=""
      width={20}
      height={20}
      draggable={false}
      onError={() => setFailed((previous) => new Set(previous).add(src))}
    />
  );
}
