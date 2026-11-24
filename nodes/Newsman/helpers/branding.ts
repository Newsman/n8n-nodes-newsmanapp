/** List prop that holds brandfetch / branding payload (banners, website, …). */
export const BRANDING_PROP_NAME = 'branding';

export type BrandingBanner = {
  src: string;
  href: string;
};

function websiteHrefFallback(payload: Record<string, unknown>): string {
  const website = String(payload.website ?? '').trim();
  if (!website) return '';
  if (/^https?:\/\//i.test(website)) return website;
  return `https://${website}`;
}

/**
 * Resolve the branding object from list.getProp (object itself) or
 * list.getProps (nested under `branding`).
 */
export function unwrapBrandingPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  const root = payload as Record<string, unknown>;
  if (Array.isArray(root.banners) || root.website || root.logo_url) {
    return root;
  }
  const nested = root.branding;
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return nested as Record<string, unknown>;
  }
  return root;
}

/**
 * Normalize list.getProp(branding) / getProps.branding into { src, href } banners.
 * Empty href values fall back to the branding `website` (then src as last resort).
 */
export function extractBrandingBanners(payload: unknown): BrandingBanner[] {
  const root = unwrapBrandingPayload(payload);

  const candidates: unknown[] = [];
  if (Array.isArray(root.banners)) {
    candidates.push(...root.banners);
  }
  if (Array.isArray(root.banner)) {
    candidates.push(...root.banner);
  }

  const fallbackHref = websiteHrefFallback(root);
  const out: BrandingBanner[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const src = String(row.src ?? row.banner_src ?? row.url ?? '').trim();
    const href = String(row.href ?? row.banner_url ?? row.link ?? '').trim();
    if (!src || src.startsWith('data:')) continue;
    const resolvedHref = href || fallbackHref || src;
    const key = `${src}||${resolvedHref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ src, href: resolvedHref });
  }
  return out;
}

/** Pick one banner at random (PHP shuffle + first). */
export function pickBrandingBanner(
  banners: BrandingBanner[],
): BrandingBanner | null {
  if (banners.length < 1) return null;
  const idx = Math.floor(Math.random() * banners.length);
  return banners[idx];
}
