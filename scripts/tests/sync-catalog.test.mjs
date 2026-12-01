import test from "node:test";
import assert from "node:assert/strict";
import { prepareSyncCatalog, publicationExclusionReason } from "../catalog-policy.mjs";

const NOW = Date.parse("2026-12-01T10:06:00.814Z");
const DAY = 86_400_000;
const sources = {
  gupy: null,
  inhire: "inhire_publication_or_created",
  greenhouse: "first_published",
  lever: "createdAt",
  ashby: "publishedAt",
  infojobs: "infojobs_listing_js_date",
};
function job(source, id = source, timestamp = NOW - DAY, overrides = {}) {
  return {
    source, external_id: id, title: "Analista de Dados",
    company: "Empresa Exemplo", application_url: "https://example.com/vaga",
    published_at: new Date(timestamp).toISOString(),
    published_at_source: sources[source], ...overrides,
  };
}
function fullCatalog() {
  return Object.keys(sources).map((source) => job(source));
}

test("regressão: duas vagas InfoJobs expiram entre merge e sync", () => {
  const expired = [
    job("infojobs", "12217284", NOW - 7 * DAY - 1),
    job("infojobs", "12248499", NOW - 7 * DAY - 100),
  ];
  for (const row of expired) {
    assert.equal(publicationExclusionReason(row, NOW - 1000), null);
  }
  const input = [...fullCatalog(), ...expired];
  const result = prepareSyncCatalog(input, { nowMs: NOW });
  assert.equal(result.jobs.length, 6);
  assert.deepEqual(result.expired, expired);
  assert.equal(result.sourceCounts.infojobs, 1);
  assert.equal(result.coverage.partial, false);
  assert.equal(input.length, 8);
});

test("limite inclusivo de sete dias e descarte um milissegundo depois", () => {
  const boundary = job("lever", "boundary", NOW - 7 * DAY);
  const result = prepareSyncCatalog([...fullCatalog(), boundary], { nowMs: NOW });
  assert.ok(result.jobs.includes(boundary));
  const next = prepareSyncCatalog([...fullCatalog(), boundary], { nowMs: NOW + 1 });
  assert.deepEqual(next.expired, [boundary]);
});

test("não descarta silenciosamente dados inválidos, inclusive expirados", () => {
  const cases = [
    [job("infojobs", "old-invalid", NOW - 8 * DAY, { published_at_source: "first_seen" }), /unverified_publication_date/],
    [job("infojobs", "old-missing", NOW - 8 * DAY, { company: "" }), /missing_required_field/],
    [job("gupy", "future", NOW + 1), /future_publication_date/],
    [job("gupy", "no-date", NOW, { published_at: null }), /missing_publication_date/],
    [job("gupy", "bad-date", NOW, { published_at: "invalid" }), /invalid_publication_date/],
    [job("unknown", "unknown"), /unknown_source/],
    [null, /invalid_job/],
  ];
  for (const [row, reason] of cases) {
    assert.throws(() => prepareSyncCatalog([...fullCatalog(), row], { nowMs: NOW }), reason);
  }
});

test("revalida cobertura após expiração e não inventa carga parcial", () => {
  const five = fullCatalog().filter((row) => row.source !== "infojobs");
  const expired = job("infojobs", "expired", NOW - 8 * DAY);
  assert.throws(() => prepareSyncCatalog([...five, expired], { nowMs: NOW }), /Fontes sem vagas elegíveis: infojobs/);
  assert.throws(() => prepareSyncCatalog(fullCatalog().filter((row) => row.source !== "gupy"), { nowMs: NOW, allowMissingInfojobs: true }), /gupy/);
  const partial = prepareSyncCatalog(five, { nowMs: NOW, allowMissingInfojobs: true });
  assert.equal(partial.coverage.partial, true);
  assert.equal(partial.jobs.length, 5);
  assert.throws(() => prepareSyncCatalog(fullCatalog(), { nowMs: NOW, allowMissingInfojobs: true }), /Flag de fallback/);
});

test("bloqueia catálogo vazio, totalmente expirado ou relógio inválido", () => {
  assert.throws(() => prepareSyncCatalog([], { nowMs: NOW }), /Catálogo vazio/);
  assert.throws(() => prepareSyncCatalog(Object.keys(sources).map((source) => job(source, source, NOW - 8 * DAY)), { nowMs: NOW }), /sem vagas elegíveis/);
  assert.throws(() => prepareSyncCatalog(fullCatalog(), { nowMs: NaN }), /Referência temporal inválida/);
});
