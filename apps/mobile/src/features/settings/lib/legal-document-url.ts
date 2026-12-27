const DEFAULT_MARKETING_SITE_URL = "https://github.com/chaos-03x/chaos-code";
const README_URL = `${DEFAULT_MARKETING_SITE_URL}/blob/main/README.md`;
const LICENSE_URL = `${DEFAULT_MARKETING_SITE_URL}/blob/main/LICENSE`;

function resolveMarketingSiteUrl(override: string | undefined): URL | undefined {
  const trimmed = override?.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return undefined;
    }

    url.search = "";
    url.hash = "";
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/`;
    return url;
  } catch {
    return undefined;
  }
}

const MARKETING_SITE_URL = resolveMarketingSiteUrl(process.env.EXPO_PUBLIC_MARKETING_SITE_URL);

function marketingSiteDocumentUrl(path: string, fallback: string): string {
  return MARKETING_SITE_URL === undefined ? fallback : new URL(path, MARKETING_SITE_URL).toString();
}

const PRIVACY_POLICY_URL = marketingSiteDocumentUrl("privacy-policy", README_URL);
const SECURITY_POLICY_URL = marketingSiteDocumentUrl("security-policy", README_URL);
const TERMS_OF_SERVICE_URL = marketingSiteDocumentUrl("terms-of-service", LICENSE_URL);
export const LEGAL_URL = marketingSiteDocumentUrl("legal", README_URL);

const ALLOWED_LEGAL_DOCUMENT_URLS = [
  LEGAL_URL,
  PRIVACY_POLICY_URL,
  TERMS_OF_SERVICE_URL,
  SECURITY_POLICY_URL,
] as const;

function webDocumentIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

const ALLOWED_LEGAL_DOCUMENT_IDENTITIES = new Set(
  ALLOWED_LEGAL_DOCUMENT_URLS.map(webDocumentIdentity).filter(
    (value): value is string => value !== null,
  ),
);

export function isLegalDocumentUrl(value: string): boolean {
  const identity = webDocumentIdentity(value);
  return identity !== null && ALLOWED_LEGAL_DOCUMENT_IDENTITIES.has(identity);
}
