import * as path from 'path';

const commitID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const reviewFileID = /^[a-f0-9]{64}$/;

export type ReviewPreviewSource =
  { range: string; githubPR?: never; githubPRURL?: never; sinceReview?: never } |
  { githubPR: string; sinceReview?: string; range?: never; githubPRURL?: never } |
  { githubPRURL: string; sinceReview?: string; range?: never; githubPR?: never };

export type ReviewPreviewOptions = ReviewPreviewSource & {
  provenance?: boolean;
  impact?: boolean;
  decisionQuery?: string;
  decisionValidAt?: string;
  rulesPath?: string;
  fileIDs?: string[];
  sectionID?: string;
};

export function reviewRangeError(input: string): string | undefined {
  const range = input.trim();
  const refs = range.split(range.includes('...') ? '...' : '..');
  if (Buffer.byteLength(range) > 4096 || /[\u0000-\u001f\u007f]/.test(range) ||
      refs.length !== 2 || refs.some(ref => !ref || ref !== ref.trim() || ref.includes('..') || ref.startsWith('-') || ref.startsWith('.'))) {
    return 'Enter two Git revisions as BASE...HEAD or BASE..HEAD.';
  }
  return undefined;
}

export function decisionQueryError(query: string): string | undefined {
  if (Buffer.byteLength(query) > 4096 || query.includes('\0') || !/[\p{L}\p{N}_]/u.test(query)) {
    return 'Enter at least one search word and keep the query within 4096 bytes.';
  }
  return undefined;
}

export function decisionValidityError(value: string): string | undefined {
  const text = value.trim();
  const date = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(text);
  if (!date || !(Date.parse(text) >= 0) || Number(date[3]) > new Date(Date.UTC(Number(date[1]), Number(date[2]), 0)).getUTCDate()) {
    return 'Enter an RFC3339 date and time at or after 1970, such as 2026-06-01T00:00:00Z.';
  }
  return undefined;
}

export function reviewRulesPathError(file: string): string | undefined {
  const normalized = path.posix.normalize(file);
  if (!file.trim() || Buffer.byteLength(file) > 4096 || /[\\\u0000-\u001f\u007f]/.test(file) ||
      /^[a-z]:/i.test(file) || path.posix.isAbsolute(file) || file.endsWith('/') || normalized === '.' || normalized === '..' ||
      normalized.startsWith('../')) {
    return 'Enter a file path relative to the repository root using forward slashes.';
  }
  return undefined;
}

function reviewSourceArgs(source: ReviewPreviewSource): string[] {
  if (source.githubPR !== undefined || source.githubPRURL !== undefined) {
    let args: string[];
    if (source.githubPRURL !== undefined) {
      const link = normalizeReviewGitHubURL(source.githubPRURL);
      if (!link) throw new Error('Enter a github.com pull request URL.');
      args = [`--github-pr-url=${link}`];
    } else {
      if (!source.githubPR || source.githubPR.includes('\0')) throw new Error('Choose a local GitHub pull request JSON file.');
      args = [`--github-pr=${source.githubPR}`];
    }
    if (source.sinceReview !== undefined) {
      if (!source.sinceReview || source.sinceReview.includes('\0')) throw new Error('Choose a saved Trace review JSON report.');
      args.push(`--since-review=${source.sinceReview}`);
    }
    return args;
  }
  const rangeError = reviewRangeError(source.range);
  if (rangeError) throw new Error(rangeError);
  return [`--rev=${source.range.trim()}`];
}

export function normalizeReviewGitHubURL(input: string): string | undefined {
  if (Buffer.byteLength(input) > 4096 || /[\u0000-\u001f\u007f]/.test(input)) return undefined;
  const link = input.trim().split(/[?#]/, 1)[0];
  const parts = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]*)(?:\/(?:files|commits|checks|conversation))?\/?$/i.exec(link);
  if (!parts || parts[1].length + parts[2].length + 1 > 200 || !Number.isSafeInteger(Number(parts[3])) ||
      [parts[1], parts[2]].some(part => part === '.' || part === '..')) return undefined;
  return `https://github.com/${parts[1]}/${parts[2]}/pull/${parts[3]}`;
}

export function reviewCatalogArgs(source: ReviewPreviewSource): string[] {
  return ['review', '--json', '--list-files', ...reviewSourceArgs(source)];
}

export function reviewSectionsArgs(source: ReviewPreviewSource, fileID: string): string[] {
  if (!reviewFileID.test(fileID)) throw new Error('Select one file from the current review.');
  return ['review', '--json', '--list-sections', ...reviewSourceArgs(source), `--file-id=${fileID}`];
}

export function reviewPreviewArgs(options: ReviewPreviewOptions): string[] {
  const args = ['review', '--json', '--structured', '--no-launch', ...reviewSourceArgs(options)];
  if (options.fileIDs !== undefined) {
    if (options.fileIDs.length < 1 || options.fileIDs.length > 4096 ||
        new Set(options.fileIDs).size !== options.fileIDs.length || options.fileIDs.some(id => !reviewFileID.test(id))) {
      throw new Error('Select reviewable files from the current file list.');
    }
    args.push(...options.fileIDs.map(id => `--file-id=${id}`));
  }
  if (options.sectionID !== undefined) {
    if (options.fileIDs?.length !== 1 || !reviewFileID.test(options.sectionID)) {
      throw new Error('Select a section of one reviewable file.');
    }
    args.push(`--section-id=${options.sectionID}`);
  }
  if (options.provenance) args.push('--with-provenance');
  if (options.impact) args.push('--with-impact');
  if (options.decisionQuery !== undefined) {
    const queryError = decisionQueryError(options.decisionQuery);
    if (queryError) throw new Error(queryError);
    args.push(`--decision-query=${options.decisionQuery.trim()}`);
  }
  if (options.decisionValidAt !== undefined) {
    if (options.decisionQuery === undefined) throw new Error('Choose a project decisions query first.');
    const validityError = decisionValidityError(options.decisionValidAt);
    if (validityError) throw new Error(validityError);
    args.push(`--decision-valid-at=${options.decisionValidAt.trim()}`);
  }
  if (options.rulesPath !== undefined) {
    const rulesError = reviewRulesPathError(options.rulesPath);
    if (rulesError) throw new Error(rulesError);
    args.push(`--rules=${options.rulesPath}`);
  }
  return args;
}

interface ReviewRevision {
  base: string;
  head: string;
  pullRequest?: { repository: string; number: number; baseTip: string };
  pullRequestBase?: string;
}

export type ReviewSourceRevision = Pick<ReviewRevision, 'base' | 'head' | 'pullRequestBase'>;

export interface ReviewSourceTarget {
  side: 'base' | 'head';
  kind: 'symbol' | 'caller' | 'test' | 'http_test';
  path: string;
  line: number;
}

const reviewSourceKinds = new Set(['symbol', 'caller', 'test', 'http_test']);
const maxReviewSourceBytes = 1024 * 1024;

function validReviewSourceTarget(value: unknown): value is ReviewSourceTarget {
  const target = value as ReviewSourceTarget | null;
  return !!target && (target.side === 'base' || target.side === 'head') && reviewSourceKinds.has(target.kind) &&
    typeof target.path === 'string' && !!target.path && Buffer.byteLength(target.path) <= 512 &&
    !/^[\x00-\x7f]:|[\\\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(target.path) &&
    !path.posix.isAbsolute(target.path) && path.posix.normalize(target.path) === target.path && !target.path.endsWith('/') &&
    target.path !== '.' && target.path !== '..' && !target.path.startsWith('../') &&
    Number.isSafeInteger(target.line) && target.line >= 1 && target.line <= maxReviewSourceBytes;
}

export function committedReviewSourceArgs(revision: ReviewSourceRevision, target: ReviewSourceTarget): string[] {
  if (!validReviewSourceTarget(target) || !commitID.test(revision.base) || !commitID.test(revision.head) ||
      (revision.pullRequestBase !== undefined && !commitID.test(revision.pullRequestBase))) {
    throw new Error('Invalid committed review source location.');
  }
  const args = ['review', 'source', `--base=${revision.base}`, `--head=${revision.head}`];
  if (revision.pullRequestBase) args.push(`--review-policy-rev=${revision.pullRequestBase}`);
  return [...args, `--side=${target.side}`, `--line=${target.line}`, '--', target.path];
}

export function parseReviewSource(text: string, revision: ReviewSourceRevision, target: ReviewSourceTarget): string {
  const source = JSON.parse(text);
  if (source?.protocol !== 1 || source.commit !== revision[target.side] || source.path !== target.path ||
      source.line !== target.line || typeof source.text !== 'string' || Buffer.byteLength(source.text) > maxReviewSourceBytes ||
      /\0|\r(?!\n)/.test(source.text)) throw new Error('Trace returned invalid committed review source.');
  const lines = source.text.split('\n').length - (source.text.endsWith('\n') ? 1 : 0);
  if (!source.text || target.line > lines) throw new Error('The requested line is absent at that commit.');
  return source.text;
}

export interface ReviewPlan extends ReviewRevision {
  prompt: string;
  preview?: ReviewPreviewEvidence;
  criteria?: { path: string; commit: string };
  scope?: { selected: number; available: number };
  section?: ReviewSection;
  unchanged?: boolean;
}

export interface ReviewSection {
  number: number;
  total: number;
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
}

type SectionChoice = { range: ReviewSection; id: string; patchBytes: number };

export interface ReviewSectionCatalog extends ReviewRevision {
  fileID: string;
  path: string;
  sections: SectionChoice[];
}

export interface ReviewCatalog extends ReviewRevision {
  files: { id: string; path: string; added: number; removed: number; binary: boolean }[];
}

const evidenceSections = new Map([
  ['criteria', { label: 'Review criteria', tag: 'untrusted_review_criteria' }],
  ['provenance', { label: 'Recorded provenance', tag: 'untrusted_provenance' }],
  ['impact', { label: 'Caller impact', tag: 'untrusted_change_impact' }],
  ['decisions', { label: 'Project decisions', tag: 'untrusted_project_decisions' }],
  ['diff', { label: 'Patch', tag: 'untrusted_diff' }],
]);

interface ReviewPreviewEvidence {
  file_count: number;
  diff_parsed: boolean;
  files: { path: string; stats?: { added: number; removed: number; binary: boolean; deleted: boolean } }[];
  sections: { kind: string; line: number }[];
  source_targets?: ReviewSourceTarget[];
}

interface ReviewPreviewWire extends ReviewPreviewEvidence {
  version: number;
  sections: { kind: string; line: number; text: string }[];
}

function parsePreviewEvidence(value: unknown, prompt: string): ReviewPreviewEvidence | undefined {
  // Before the field existed, the same CLI entry point returned only a prompt.
  if (value === undefined) return undefined;
  const preview = value as ReviewPreviewWire | null;
  if (preview && Number.isSafeInteger(preview.version) && preview.version > 1) return undefined;
  const invalid = () => new Error('Trace returned invalid review evidence.');
  if (preview?.version !== 1 || !Array.isArray(preview.sections) || preview.sections.length > evidenceSections.size ||
      !Array.isArray(preview.files) || preview.files.length > 128 || !Number.isSafeInteger(preview.file_count) ||
      preview.file_count < preview.files.length || typeof preview.diff_parsed !== 'boolean') throw invalid();
  const pathBytes = preview.files.reduce((total, file) => {
    if (!file || typeof file.path !== 'string' || !file.path.length) throw invalid();
    const stats = file.stats;
    if (preview.diff_parsed && (!stats || !Number.isSafeInteger(stats.added) || stats.added < 0 ||
        !Number.isSafeInteger(stats.removed) || stats.removed < 0 || typeof stats.binary !== 'boolean' || typeof stats.deleted !== 'boolean')) throw invalid();
    if (!preview.diff_parsed && stats !== undefined) throw invalid();
    return total + Buffer.byteLength(file.path);
  }, 0);
  if (pathBytes > 32 * 1024) throw invalid();
  const lineOffsets = [0, ...Array.from(prompt.matchAll(/\r\n|\r|\n/g), match => match.index + match[0].length)];
  const seen = new Set<string>();
  let previous = 0;
  const sections = preview.sections.map(section => {
    const definition = evidenceSections.get(section?.kind);
    if (!definition || seen.has(section.kind) || !Number.isSafeInteger(section.line) || section.line < 2 ||
        section.line <= previous || section.line > lineOffsets.length || typeof section.text !== 'string' || !section.text) throw invalid();
    const tag = prompt.slice(lineOffsets[section.line - 2], lineOffsets[section.line - 1]).trimEnd();
    if (tag !== `<${definition.tag}>` || !prompt.startsWith(section.text + `</${definition.tag}>`, lineOffsets[section.line - 1])) throw invalid();
    seen.add(section.kind);
    previous = section.line;
    return { kind: section.kind, line: section.line };
  });
  if (sections.at(-1)?.kind !== 'diff') throw invalid();
  const parsed: ReviewPreviewEvidence = { file_count: preview.file_count, files: preview.files, diff_parsed: preview.diff_parsed, sections };
  if (preview.source_targets !== undefined) {
    const targets = preview.source_targets;
    if (!sections.some(section => section.kind === 'impact') || !Array.isArray(targets) || targets.length > 64) throw invalid();
    let bytes = 0;
    const locations = new Set<string>();
    for (const target of targets) {
      if (!validReviewSourceTarget(target)) throw invalid();
      const key = JSON.stringify([target.side, target.path, target.line]);
      bytes += Buffer.byteLength(target.path);
      if (locations.has(key) || bytes > 16 * 1024) throw invalid();
      locations.add(key);
    }
    parsed.source_targets = targets;
  }
  return parsed;
}

export function parseReviewRevision(value: unknown, invalid: () => Error): ReviewRevision {
  const { base, head, pull_request: provided, follow_up: followUp } = (value ?? {}) as {
    base?: unknown; head?: unknown; pull_request?: any; follow_up?: { pull_request_base?: unknown };
  };
  if (typeof base !== 'string' || !commitID.test(base) || typeof head !== 'string' ||
      !commitID.test(head) || base.length !== head.length) throw invalid();
  const revision: ReviewRevision = { base, head };
  if (followUp !== undefined) {
    const prBase = followUp?.pull_request_base;
    if (!provided || typeof prBase !== 'string' || !/^[a-f0-9]{40}$/.test(prBase) || head.length !== 40) throw invalid();
    revision.pullRequestBase = prBase;
  }
  if (provided === undefined) return revision;
  if (!provided || typeof provided.repository !== 'string' || provided.repository.length > 200 ||
      !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(provided.repository) ||
      provided.repository.split('/').some((part: string) => part === '.' || part === '..') ||
      !Number.isSafeInteger(provided.number) || provided.number < 1 || typeof provided.base_tip !== 'string' ||
      !/^[a-f0-9]{40}$/.test(provided.base_tip) || head.length !== 40) {
    throw new Error('Trace returned an invalid GitHub pull request identity.');
  }
  revision.pullRequest = { repository: provided.repository, number: provided.number, baseTip: provided.base_tip };
  return revision;
}

export function parseReviewCatalog(text: string): ReviewCatalog {
  const report = JSON.parse(text);
  const invalid = () => new Error('Trace returned an invalid changed-file list.');
  if (report?.protocol !== 1 || !Array.isArray(report.files) || report.files.length > 4096) throw invalid();
  const seen = new Set<string>();
  let bytes = 0;
  const files = (report.files as ReviewCatalog['files']).map(file => {
    if (!file || typeof file.id !== 'string' || !reviewFileID.test(file.id) || seen.has(file.id) ||
        typeof file.path !== 'string' || !file.path || !Number.isSafeInteger(file.added) || file.added < 0 ||
        !Number.isSafeInteger(file.removed) || file.removed < 0 || typeof file.binary !== 'boolean') {
      throw invalid();
    }
    seen.add(file.id);
    bytes += Buffer.byteLength(file.path);
    return file;
  });
  if (bytes > 512 * 1024) throw invalid();
  return { ...parseReviewRevision(report.revision, invalid), files };
}

function parseSection(value: unknown, invalid: () => Error): ReviewSection {
  const { number, total, old_start, old_count, new_start, new_count } = (value ?? {}) as ReviewSection;
  if (![number, total, old_start, old_count, new_start, new_count].every(n => Number.isSafeInteger(n) && n >= 0) ||
      total > 4096 || number < 1 || number > total || old_start + old_count > 500002 ||
      new_start + new_count > 500002 || (old_count > 0 && old_start === 0) ||
      (new_count > 0 && new_start === 0) || old_count + new_count === 0) throw invalid();
  return { number, total, old_start, old_count, new_start, new_count };
}

export function parseReviewSections(text: string): ReviewSectionCatalog {
  const report = JSON.parse(text);
  const invalid = () => new Error('Trace returned an invalid section list.');
  if (report?.protocol !== 1 || typeof report.file_id !== 'string' || !reviewFileID.test(report.file_id) ||
      typeof report.path !== 'string' || !report.path || Buffer.byteLength(report.path) > 64 * 1024 ||
      !Array.isArray(report.sections) || report.sections.length < 1 || report.sections.length > 4096) throw invalid();
  const seen = new Set<string>();
  const sections = report.sections.map((section: { id?: string; patch_bytes?: number }, i: number) => {
    const range = parseSection(section, invalid);
    const id = section.id;
    const patchBytes = section.patch_bytes;
    if (range.number !== i + 1 || range.total !== report.sections.length || typeof id !== 'string' ||
        !reviewFileID.test(id) || seen.has(id) || typeof patchBytes !== 'number' ||
        !Number.isSafeInteger(patchBytes) || patchBytes < 0 || patchBytes > 48 * 1024) throw invalid();
    seen.add(id);
    return { range, id, patchBytes };
  });
  return { ...parseReviewRevision(report.revision, invalid), fileID: report.file_id, path: report.path, sections };
}

export function reviewSectionLabel(section: ReviewSection): string {
  const lines = (start: number, count: number) => count === 0 ? (start === 0 ? 'start of file' : `after line ${start}`) :
    count === 1 ? `line ${start}` : `lines ${start}–${start + count - 1}`;
  return `Base ${lines(section.old_start, section.old_count)} · Head ${lines(section.new_start, section.new_count)}`;
}

export function parseReviewPlan(text: string): ReviewPlan {
  const report = JSON.parse(text);
  const invalid = () => new Error('Trace returned an invalid committed review preview.');
  if (report?.protocol !== 1) throw invalid();
  const revision = parseReviewRevision(report.revision, invalid);
  if (report.status === 'unchanged' && revision.pullRequestBase && Array.isArray(report.results) && report.results.length === 0) {
    return { ...revision, prompt: '', unchanged: true };
  }
  const result = Array.isArray(report?.results) && report.results.length === 1 ? report.results[0] : undefined;
  if (result?.status !== 'planned' || typeof result.prompt !== 'string' ||
      !result.prompt.trim() || Buffer.byteLength(result.prompt) > 256 * 1024) throw invalid();
  const plan: ReviewPlan = { ...revision, prompt: result.prompt };
  if (report.scope !== undefined) {
    const { selected, available } = report.scope ?? {};
    if (!Number.isSafeInteger(selected) || selected < 1 || !Number.isSafeInteger(available) || available < selected) throw invalid();
    plan.scope = { selected, available };
  }
  if (report.section !== undefined) {
    if (plan.scope?.selected !== 1) throw invalid();
    plan.section = parseSection(report.section, invalid);
  }
  const preview = parsePreviewEvidence(report.preview, result.prompt);
  if (plan.scope && preview && preview.file_count !== plan.scope.selected) throw invalid();
  if (preview) plan.preview = preview;
  if (report.criteria !== undefined) {
    const { path: rulesPath, commit } = report.criteria ?? {};
    if (typeof rulesPath !== 'string' || !rulesPath.length || Buffer.byteLength(rulesPath) > 4096 ||
        commit !== (revision.pullRequestBase ?? revision.base) ||
        !preview?.sections.some(section => section.kind === 'criteria')) {
      throw new Error('Trace returned an invalid review criteria source.');
    }
    plan.criteria = { path: rulesPath, commit };
  }
  return plan;
}

export function reviewDisplayPath(file: string): string {
  return JSON.stringify(file).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

export function renderReviewPreview(plan: ReviewPlan): { content: string; targets: { label: string; line: number }[] } {
  const lines = ['Trace review preview'];
  if (plan.pullRequest) {
    lines.push(`GitHub pull request ${plan.pullRequest.repository}#${plan.pullRequest.number}`, `Base tip ${plan.pullRequest.baseTip}`);
  }
  if (plan.pullRequestBase) {
    lines.push(`Merge base ${plan.pullRequestBase}`, `Previously reviewed head ${plan.base}`);
  } else {
    lines.push(`${plan.pullRequest ? 'Merge base' : 'Base'} ${plan.base}`);
  }
  lines.push(`Head ${plan.head}`);
  if (plan.criteria) lines.push(`Review criteria ${reviewDisplayPath(plan.criteria.path)} at ${plan.criteria.commit}`);
  if (plan.scope) lines.push(`Review covers ${plan.scope.selected} of ${plan.scope.available} reviewable changed files`);
  if (plan.section) lines.push(`File section ${plan.section.number} of ${plan.section.total}`, reviewSectionLabel(plan.section));
  lines.push('');
  const targets: { label: string; line: number }[] = [];
  if (plan.preview) {
    const { files, file_count: fileCount, diff_parsed: diffParsed, sections } = plan.preview;
    targets.push({ label: 'Changed files', line: lines.length + 1 });
    lines.push(`Changed files (${fileCount})`);
    for (const { path, stats } of files) {
      const display = reviewDisplayPath(path);
      const counts = stats ? (stats.binary ? 'binary' : `+${stats.added} −${stats.removed}`) + (stats.deleted ? ' · deleted' : '') : '';
      lines.push(counts ? `  ${display}  ${counts}` : `  ${display}`);
    }
    const omitted = fileCount - files.length;
    if (omitted > 0) lines.push(`  ${omitted} more ${omitted === 1 ? 'file' : 'files'} in the patch`);
    if (!diffParsed) lines.push('  Line counts unavailable for this patch');
    lines.push('', 'Reviewer prompt', '');
    for (const section of sections) {
      const definition = evidenceSections.get(section.kind);
      if (definition) targets.push({ label: definition.label, line: lines.length + section.line });
    }
  } else {
    targets.push({ label: 'Reviewer prompt', line: lines.length + 1 });
  }
  lines.push(plan.prompt);
  return { content: lines.join('\n'), targets };
}

interface ReviewFinding {
  number: number;
  file: string;
  startLine: number;
  endLine: number;
  severity: string;
  title: string;
  detail: string;
}

export function recordedReviewStep(text: string, head: string): number | undefined {
  const result = JSON.parse(text);
  if (!Array.isArray(result) || result.length !== 1 || result[0]?.revision !== head) {
    throw new Error('Trace returned provenance for a different revision.');
  }
  const { step, confidence } = result[0];
  if ((confidence === 'exact' || confidence === 'normalized') && Number.isSafeInteger(step) && step > 0) return step;
  return undefined;
}

function locatedReviewFindings(report: any, forPublication = false): ReviewFinding[] {
  if (report?.protocol !== 1 || !Array.isArray(report.findings) || report.findings.length > 200) {
    throw new Error('Select a structured Trace review JSON report.');
  }
  const findings: ReviewFinding[] = [];
  for (const [index, finding] of report.findings.entries()) {
    if (!finding || typeof finding.title !== 'string' || typeof finding.file !== 'string') continue;
    const file: string = finding.file;
    const { start_line: startLine, end_line: endLine = startLine } = finding;
    if (!file || path.posix.isAbsolute(file) || /[\\\u0000-\u001f]/.test(file) ||
        (!forPublication && (file.includes(':') || path.win32.isAbsolute(file))) ||
        (forPublication && /[\p{Cc}\p{Cf}]/u.test(file)) || file.split('/').some(part => part === '.' || part === '..' || !part) ||
        !Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(endLine) || endLine < startLine) continue;
    findings.push({
      number: index + 1, file, startLine, endLine,
      title: finding.title.slice(0, 200),
      detail: typeof finding.detail === 'string' ? finding.detail.slice(0, 4000) : '',
      severity: typeof finding.severity === 'string' ? finding.severity : 'info',
    });
  }
  return findings;
}

export function parseReviewReport(text: string): { head?: string; findings: ReviewFinding[] } {
  const report = JSON.parse(text);
  const findings = locatedReviewFindings(report);
  const head = report.revision?.head;
  if (head !== undefined && (typeof head !== 'string' || !commitID.test(head))) {
    throw new Error('The report has an invalid head revision.');
  }
  return { head, findings };
}

export function parsePublicationReport(text: string) {
  const report = JSON.parse(text);
  const invalid = () => new Error('Choose a completed structured review report for a GitHub pull request.');
  const revision = parseReviewRevision(report?.revision, invalid);
  if (!revision.pullRequest || report.preview !== undefined || report.status !== undefined ||
      !Array.isArray(report.results) || !report.results.length) throw invalid();
  return { revision, pullRequest: revision.pullRequest, findings: locatedReviewFindings(report, true) };
}
