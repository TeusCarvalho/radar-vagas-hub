import { WINDOW_DAYS } from "./collector-standard.mjs";
import { EXPECTED_SOURCES, validateSourceCoverage } from "./source-availability.mjs";

// A política do catálogo é uniforme mesmo que uma fonte tenha estratégia de
// busca diferente. Não altera o timestamp de publicação disponibilizado na fonte.
export const CATALOG_WINDOW_DAYS = WINDOW_DAYS;
const DAY_MS = 86_400_000;

const TRUSTED_DATE_SOURCES = {
  gupy: new Set([""]),
  inhire: new Set(["inhire_publication_or_created", "inhire_published_cache"]),
  greenhouse: new Set(["first_published"]),
  lever: new Set(["createdAt"]),
  ashby: new Set(["publishedAt"]),
  infojobs: new Set(["infojobs_listing_js_date", "infojobs_jobposting_datePosted"]),
};

// Rótulo solicitado para o catálogo. Este rótulo significa que a fonte não
// identificou a empresa, NÃO que o empregador confirmou confidencialidade.
export const UNDISCLOSED_COMPANY_LABEL = "Empresa confidencial";

function normalizedCompany(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function isUnidentifiedCompany(value) {
  return new Set([
    "", "empresa nao informada", "empresa nao identificado",
    "empresa confidencial", "confidencial", "nao informado", "nao informada",
  ]).has(normalizedCompany(value));
}

export function publicCompanyName(source, company) {
  if (source === "infojobs" && isUnidentifiedCompany(company)) {
    return UNDISCLOSED_COMPANY_LABEL;
  }
  return String(company ?? "").trim();
}

export function publicationExclusionReason(job, nowMs = Date.now(), expectedSource = null) {
  if (!job || typeof job !== "object" || Array.isArray(job)) return "invalid_job";
  const source = String(job.source ?? "").trim();
  if (!Object.hasOwn(TRUSTED_DATE_SOURCES, source)) return "unknown_source";
  if (expectedSource !== null && source !== expectedSource) return "source_mismatch";

  const published = job.published_at;
  if (typeof published !== "string" || !published.trim()) return "missing_publication_date";
  const timestamp = Date.parse(published);
  if (!Number.isFinite(timestamp)) return "invalid_publication_date";
  if (timestamp > nowMs) return "future_publication_date";

  const provenance = String(job.published_at_source ?? "").trim();
  if (!TRUSTED_DATE_SOURCES[source].has(provenance)) {
    return "unverified_publication_date";
  }
  if (nowMs - timestamp > CATALOG_WINDOW_DAYS * DAY_MS) return "outside_window";
  return null;
}

/**
 * Revalida a janela no instante do sync: vagas podem expirar após o merge.
 * Somente expiração com data confiável é descartada; demais erros bloqueiam
 * a carga. A cobertura é verificada novamente sobre as vagas elegíveis.
 */
export function prepareSyncCatalog(jobs, { nowMs = Date.now(), allowMissingInfojobs = false } = {}) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error("Catálogo vazio ou inválido. Sincronização cancelada.");
  }
  if (!Number.isFinite(nowMs)) throw new Error("Referência temporal inválida.");

  const eligible = [];
  const expired = [];
  const invalid = [];
  const sourceCounts = Object.fromEntries(EXPECTED_SOURCES.map((source) => [source, 0]));

  for (const job of jobs) {
    const publicationReason = publicationExclusionReason(job, nowMs);
    const missingRequired = !job?.external_id || !job?.title || !job?.company || !job?.application_url;
    if (publicationReason === "outside_window" && !missingRequired) {
      expired.push(job);
    } else if (publicationReason || missingRequired) {
      invalid.push({ job, reason: missingRequired && publicationReason === "outside_window"
        ? "missing_required_field" : publicationReason ?? "missing_required_field" });
    } else {
      eligible.push(job);
      sourceCounts[job.source] += 1;
    }
  }

  if (invalid.length > 0) {
    const sample = invalid.slice(0, 5)
      .map(({ job, reason }) => `${job?.source ?? "?"}:${job?.external_id ?? "?"} (${reason})`);
    throw new Error(`${invalid.length} vagas inválidas: ${sample.join(", ")}. Sincronização cancelada.`);
  }
  if (eligible.length === 0) {
    throw new Error("Catálogo sem vagas elegíveis. Sincronização cancelada.");
  }
  const coverage = validateSourceCoverage(sourceCounts, { allowMissingInfojobs });
  return { jobs: eligible, expired, sourceCounts, coverage };
}
