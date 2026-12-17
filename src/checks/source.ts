/** source.* 검사(문서 읽기·인용 대조·분류·동기화 사본·이름 충돌·설정 변경). */
import { josa } from '../core/josa.js';
import path from 'node:path';
import type { CoverageUnit, Observation } from '../core/types.js';
import { observationLocators } from '../core/ledger.js';
import type { CheckContext } from './context.js';
import type { CellOutcome, CheckSpec, QuestionDraft } from './types.js';
import { checked, locatorFor, na, obsDeps, skipped } from './util.js';

function docUnit(id: string): CoverageUnit {
  return { type: 'doc', id };
}

function docDeps(ctx: CheckContext, id: string): unknown {
  const d = ctx.doc(id);
  return { doc: id, version: d?.version ?? null, error: d?.error ?? null };
}

const readable: CheckSpec = {
  id: 'source.readable',
  evaluate(ctx) {
    return [...ctx.docs.values()].map((d) => {
      const u = docUnit(d.meta.id);
      if (d.text !== undefined) return checked(u, docDeps(ctx, d.meta.id));
      return checked(u, docDeps(ctx, d.meta.id), [{
        severity: '주의',
        title: `문서를 열 수 없어요: ${d.meta.title ?? d.meta.id}`,
        why: `${d.error ?? '읽기 실패'}. 이 문서에 기대는 검사는 모두 ‘문서를 열 수 없어요’로 빠져요.`,
        evidence: [],
        fixOptions: ['파일이 UTF-8 텍스트인지, 동기화가 끝났는지 확인한 뒤 다시 읽기(nh_scan)'],
        ...(d.meta.chapterNo ? { chapter: d.meta.chapterNo } : {}),
      }]);
    });
  },
};

const quoteVerify: CheckSpec = {
  id: 'source.quote-verify',
  evaluate(ctx) {
    return [...ctx.docs.values()].map((d) => {
      const u = docUnit(d.meta.id);
      if (d.meta.kind === '아이디어') return na(u, 'idea-doc', docDeps(ctx, d.meta.id));
      if (d.text === undefined) return skipped(u, 'unreadable', docDeps(ctx, d.meta.id));
      const fails = ctx.quoteFailures.filter((f) => f.loc.doc === d.meta.id);
      const using = ctx.obs.filter((o) => observationLocators(o).some((l) => l.doc === d.meta.id));
      const deps = { doc: docDeps(ctx, d.meta.id), obs: obsDeps(ctx, [...using, ...fails.map((f) => f.obs)]) };
      return checked(u, deps, fails.map((f) => ({
        severity: '참고' as const,
        title: `인용이 원문에서 사라졌어요: “${f.loc.quote.slice(0, 30)}”`,
        why: `${f.reason} 이 인용에 기댄 기록은 이번 검수에서 뺐어요. 원문을 다시 읽고 추출하면 돌아와요.`,
        evidence: [],
        refs: [f.obs.id],
        ...(d.meta.chapterNo ? { chapter: d.meta.chapterNo } : {}),
      })));
    });
  },
};

const unclassified: CheckSpec = {
  id: 'source.unclassified',
  evaluate(ctx) {
    const cited = new Set<string>();
    for (const o of ctx.obs) for (const l of observationLocators(o)) cited.add(l.doc);
    return [...ctx.docs.values()].map((d) => {
      const u = docUnit(d.meta.id);
      if (d.meta.kind === '아이디어') return na(u, 'idea-doc');
      if (d.meta.kind === '원고') return na(u, 'manuscript');
      if (d.text === undefined) return skipped(u, 'unreadable', docDeps(ctx, d.meta.id));
      const deps = { doc: docDeps(ctx, d.meta.id), cited: cited.has(d.meta.id) };
      if (cited.has(d.meta.id) || d.paragraphs.length === 0) return checked(u, deps);
      const first = d.paragraphs.find((p) => !/^#/.test(p.text)) ?? d.paragraphs[0]!;
      const loc = locatorFor(ctx, d.meta.id, first.text, first.no);
      const q: QuestionDraft = {
        kind: 'classify',
        target: loc ? { locator: loc } : { work: true },
        question: `‘${d.meta.path ?? d.meta.id}’${josa(d.meta.path ?? d.meta.id, '은/는')} 어떤 내용으로 읽을까요? 아직 이 문서에서 뽑은 설정이 없어요.`,
        options: ['확정 설정(설정집)', '줄거리 계획', '아이디어(검수 제외)', '추출을 다시 해 주세요'],
        reason: '어느 축에도 반영되지 않은 문서는 조용히 빠지지 않도록 물어봐요.',
        raisedBy: 'source.unclassified',
        ...(loc ? { evidence: [loc] } : {}),
        answerForm: 'choice',
      };
      return checked(u, deps, [], [q]);
    });
  },
};

/** 동기화 충돌 사본 이름(OneDrive `3화-DESKTOP-AB12.md`, iCloud `3화 2.md`, Dropbox `(충돌 사본)` 등). 패턴은 미검증. */
const CONFLICT_COPY_RE = /^(.*?)(?:-[A-Z][A-Z0-9]{2,}(?:-[A-Z0-9]+)*| \d+| \(\d+\)| ?\((?:[^)]*(?:conflicted copy|충돌)[^)]*)\))(\.[^.]+)$/i;

const syncConflictCopy: CheckSpec = {
  id: 'source.sync-conflict-copy',
  evaluate(ctx) {
    const ids = new Set([...ctx.docs.keys()]);
    return [...ctx.docs.values()].map((d) => {
      const u = docUnit(d.meta.id);
      const rel = d.meta.path ?? d.meta.id;
      if (d.meta.gdocs) return na(u, 'gdocs-doc');
      const base = path.posix.basename(rel);
      const m = base.match(CONFLICT_COPY_RE);
      const original = m ? path.posix.join(path.posix.dirname(rel), `${m[1]}${m[2]}`) : undefined;
      const deps = { rel, original: original && ids.has(original) ? original : null };
      if (!original || !ids.has(original)) return checked(u, deps);
      const loc = d.paragraphs[0] ? locatorFor(ctx, d.meta.id, d.paragraphs[0].text, 1) : undefined;
      return checked(u, deps, [], [{
        kind: 'identity',
        target: loc ? { locator: loc } : { entity: `doc:${d.meta.id}` },
        question: `‘${rel}’${josa(rel, '은/는')} ‘${original}’의 동기화 충돌 사본 같아요. 어느 쪽이 최신인가요?`,
        options: [`${original}${josa(original, '이/가')} 최신`, `${rel}${josa(rel, '이/가')} 최신`, '둘 다 따로 쓰는 문서'],
        reason: '동기화 충돌 사본이 원본과 나란히 있으면 어느 쪽을 검수할지 정해야 해요.',
        raisedBy: 'source.sync-conflict-copy',
        ...(loc ? { evidence: [loc] } : {}),
        answerForm: 'choice',
      }]);
    });
  },
};

const nameCollision: CheckSpec = {
  id: 'source.name-collision',
  evaluate(ctx) {
    const fold = (s: string) => s.normalize('NFC').toLowerCase();
    const groups = new Map<string, string[]>();
    for (const d of ctx.docs.values()) {
      const rel = d.meta.path ?? d.meta.id;
      const k = fold(rel);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(d.meta.id);
    }
    return [...ctx.docs.values()].map((d) => {
      const u = docUnit(d.meta.id);
      const rel = d.meta.path ?? d.meta.id;
      const same = (groups.get(fold(rel)) ?? []).filter((x) => x !== d.meta.id).sort();
      const deps = { rel, same };
      if (same.length === 0) return checked(u, deps);
      return checked(u, deps, [{
        severity: '주의',
        title: `이름이 겹치는 문서: ${rel}`,
        why: `대소문자나 한글 조합 방식만 다른 문서(${same.join(', ')})가 있어요. macOS·Windows에서 한 파일로 합쳐질 수 있어요.`,
        evidence: [],
        fixOptions: ['둘 중 하나의 이름을 바꾸기', '같은 문서라면 하나를 지우기'],
      }], [{
        kind: 'identity',
        target: { entity: `doc:${[d.meta.id, ...same].sort()[0]}` },
        question: `‘${rel}’${josa(rel, '과/와')} ‘${same[0]}’${josa(same[0] ?? '', '은/는')} 같은 문서인가요?`,
        options: ['같은 문서', '다른 문서'],
        reason: '정규화하면 같아지는 파일 이름이에요.',
        raisedBy: 'source.name-collision',
        answerForm: 'choice',
      }]);
    });
  },
};

/** 엔티티와 관련된 관찰(엔티티 자체, 그 엔티티가 주어인 사실, 그 엔티티가 낀 관계). */
export function relatedObs(ctx: CheckContext, entityId: string): Observation[] {
  const e = ctx.entity(entityId);
  if (!e) return [];
  const out: Observation[] = [e];
  for (const f of ctx.facts) if (ctx.resolve(f.subject) === entityId) out.push(f);
  for (const r of ctx.relations) if (ctx.resolve(r.a) === entityId || ctx.resolve(r.b) === entityId) out.push(r);
  return out;
}

const canonDrift: CheckSpec = {
  id: 'source.canon-drift',
  evaluate(ctx) {
    return ctx.entities.map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const rel = relatedObs(ctx, e.id);
      const deps = obsDeps(ctx, rel);
      const drifted = rel.filter((o) => o.status === 'recheck' && o.evidence.some((l) => ctx.isSettingDoc(l.doc)));
      if (drifted.length === 0) return checked(u, deps);
      const loc = drifted[0]!.evidence.find((l) => ctx.isSettingDoc(l.doc));
      return checked(u, deps, [], [{
        kind: 'intent',
        target: loc ? { locator: loc } : { entity: e.id },
        question: `‘${e.name}’ 설정 문서가 확정한 뒤에 바뀌었어요. 바뀐 내용으로 다시 확정할까요?`,
        options: ['바뀐 내용으로 다시 확정', '예전 확정 내용이 맞아요(문서를 되돌릴게요)', '둘 다 아니에요(직접 설명)'],
        reason: `확정 기록 ${drifted.length}건의 근거 문서가 바뀌어 재확인이 필요해요. 답하기 전까지 이 설정에 기대는 검사는 재확인 대기로 빠져요.`,
        raisedBy: 'source.canon-drift',
        evidence: drifted.flatMap((o) => o.evidence).slice(0, 6),
        answerForm: 'choice',
      }]);
    });
  },
};

export const SOURCE_CHECKS: CheckSpec[] = [readable, quoteVerify, unclassified, syncConflictCopy, nameCollision, canonDrift];
