/** entity.* 검사(동명·별칭 충돌·미등록·없는 대상 참조). */
import { josa } from '../core/josa.js';
import type { CoverageUnit, Locator } from '../core/types.js';
import type { CheckContext } from './context.js';
import { norm } from './context.js';
import type { CellOutcome, CheckSpec, FindingDraft, QuestionDraft } from './types.js';
import { checked, dedupeLocators, mentionLocators, obsDeps, severityFor, skipped } from './util.js';

const sameName: CheckSpec = {
  id: 'entity.same-name',
  evaluate(ctx) {
    return ctx.entities.map((e) => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const others = ctx.entities.filter((o) => o.id !== e.id && norm(o.name) === norm(e.name));
      const deps = obsDeps(ctx, [e, ...others]);
      if (others.length === 0) return checked(u, deps);
      const all = [e, ...others].sort((a, b) => (a.id < b.id ? -1 : 1));
      return checked(u, deps, [], [{
        kind: 'identity',
        target: { entity: all[0]!.id },
        question: `‘${e.name}’라는 이름이 서로 다른 대상 ${all.length}개로 기록돼 있어요(${all.map((x) => x.entityType).join(', ')}). 같은 대상인가요?`,
        options: ['같은 대상', '다른 대상'],
        reason: '같은 이름의 다른 대상이 섞이면 관계·순서 검사가 엉뚱한 대상을 볼 수 있어요.',
        raisedBy: 'entity.same-name',
        evidence: dedupeLocators(all.flatMap((x) => x.evidence)).slice(0, 6),
        answerForm: 'choice',
      }]);
    });
  },
};

/** 별칭 하나가 둘 이상을 가리키는 경우와 원고에서 문맥으로 가를 수 없는 문장. */
function aliasCollisions(ctx: CheckContext): Map<string, { alias: string; ids: string[]; ambiguous: Locator[] }[]> {
  return ctx.memoize('aliasCollisions', () => {
    const byEntity = new Map<string, { alias: string; ids: string[]; ambiguous: Locator[] }[]>();
    const seen = new Set<string>();
    for (const e of ctx.entities) {
      for (const alias of [e.name, ...e.aliases]) {
        const ids = ctx.lookup(alias);
        if (ids.length < 2) continue;
        const key = `${norm(alias)}|${ids.join(',')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // 문맥 단서: 충돌 대상들의 다른 이름(다른 대상과 겹치지 않는 것)
        const cues = ids.flatMap((id) => {
          const x = ctx.entity(id)!;
          return [x.name, ...x.aliases].filter((n) => norm(n) !== norm(alias) && ctx.lookup(n).length === 1 && n.trim().length >= 2);
        });
        const ambiguous: Locator[] = [];
        for (const ch of ctx.chapters) {
          for (const m of mentionLocators(ctx, ch.docId, alias)) {
            if (cues.some((c) => m.paragraphText.includes(c))) continue;
            ambiguous.push(m.loc);
          }
        }
        const rec = { alias, ids, ambiguous };
        for (const id of ids) {
          if (!byEntity.has(id)) byEntity.set(id, []);
          byEntity.get(id)!.push(rec);
        }
      }
    }
    return byEntity;
  });
}

const aliasCollision: CheckSpec = {
  id: 'entity.alias-collision',
  evaluate(ctx) {
    const map = aliasCollisions(ctx);
    return ctx.entities.map((e) => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const recs = map.get(e.id) ?? [];
      const involved = recs.flatMap((r) => r.ids.map((id) => ctx.entity(id)!));
      const deps = { obs: obsDeps(ctx, [e, ...involved]), mentions: recs.map((r) => [r.alias, r.ambiguous.map((l) => `${l.doc}:${l.normSha}`)]) };
      const questions: QuestionDraft[] = [];
      for (const r of recs) {
        if (r.ambiguous.length === 0) continue;
        const names = r.ids.map((id) => ctx.label(id));
        const settingLocs = r.ids.flatMap((id) => ctx.entity(id)!.evidence.filter((l) => ctx.isSettingDoc(l.doc)));
        const first = r.ambiguous[0]!;
        questions.push({
          kind: 'identity',
          target: { locator: first },
          question: `‘${r.alias}’${josa(r.alias, '이/가')} ${names.join('·')}${josa(names.join('·'), '을/를')} 모두 가리켜요. ${first.chapter ?? '?'}화 “${first.quote.replace(/^[“"]+|[”"]+$/gu, '')}” 같은 ${r.ambiguous.length}곳의 ‘${r.alias}’${josa(r.alias, '은/는')} 누구인가요?`,
          options: [...names, '곳마다 달라요(직접 알려 주기)'],
          reason: '별칭 하나가 둘 이상을 가리키는데 문맥으로 가를 수 없는 문장이 있어요.',
          raisedBy: 'entity.alias-collision',
          evidence: dedupeLocators([...r.ambiguous, ...settingLocs]).slice(0, 8),
          answerForm: 'choice',
        });
      }
      return checked(u, deps, [], questions);
    });
  },
};

const unregistered: CheckSpec = {
  id: 'entity.unregistered',
  evaluate(ctx) {
    const u: CoverageUnit = { type: 'work', id: 'work' };
    const s = ctx.setting('unregisteredMentions');
    const deps = { obs: obsDeps(ctx, ctx.entities), setting: s, docs: ctx.chapters.map((c) => c.doc.version ?? null) };
    if (s.value === undefined) return [skipped(u, 'answer-pending', deps)];
    const findings: FindingDraft[] = [];
    for (const e of ctx.entities) {
      if (e.evidence.some((l) => ctx.isSettingDoc(l.doc))) continue;
      const mentions = ctx.chapters.flatMap((c) => mentionLocators(ctx, c.docId, e.name));
      if (mentions.length < s.value) continue;
      findings.push({
        severity: '참고',
        title: `설정집에 없는 ${e.name}`,
        why: `원고에 ${mentions.length}번 나오지만 설정집에는 아직 없어요(기준 ${s.value}회${s.status === 'draft' ? ', 추천값' : ''}).`,
        evidence: mentions.slice(0, 3).map((m) => m.loc),
        refs: [e.id],
        fixOptions: ['설정집에 이 대상의 문서를 만들기', '단역이라면 그대로 두기'],
      });
    }
    return [checked(u, deps, findings)];
  },
};

const danglingRef: CheckSpec = {
  id: 'entity.dangling-ref',
  evaluate(ctx) {
    return ctx.entities.map((e): CellOutcome => {
      const u: CoverageUnit = { type: 'entity', id: e.id };
      const findings: FindingDraft[] = [];
      const used = [] as typeof ctx.obs;
      let recheck = false;
      for (const r of ctx.relations) {
        const ra = ctx.resolve(r.a);
        const rb = ctx.resolve(r.b);
        const other = ra === e.id ? r.b : rb === e.id ? r.a : undefined;
        if (other === undefined) continue;
        used.push(r);
        if (ctx.lookup(other).length > 0) continue;
        const sev = severityFor([r], '주의');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({ ...sev, title: `없는 대상을 가리키는 관계: ${e.name}–${other}`, why: `‘${other}’${josa(other, '은/는')} 설정집·색인에 없는 대상이에요.`, evidence: r.evidence, refs: [r.id], fixOptions: [`‘${other}’ 설정을 만들기`, '이름 표기를 고치기'] });
      }
      for (const f of ctx.facts) {
        if (ctx.resolve(f.subject) !== e.id || !/^(소속|소유자|상관|수장)$/.test(f.predicate.trim())) continue;
        used.push(f);
        if (ctx.lookup(f.value).length > 0) continue;
        const sev = severityFor([f], '주의');
        if (!sev) {
          recheck = true;
          continue;
        }
        findings.push({ ...sev, title: `없는 대상을 가리키는 설정: ${e.name}의 ${f.predicate}`, why: `‘${f.value}’${josa(f.value, '은/는')} 설정집·색인에 없는 대상이에요.`, evidence: f.evidence, refs: [f.id] });
      }
      const deps = obsDeps(ctx, [e, ...used]);
      if (recheck && findings.length === 0) return skipped(u, 'recheck-pending', deps);
      return checked(u, deps, findings);
    });
  },
};

export const ENTITY_CHECKS: CheckSpec[] = [sameName, aliasCollision, unregistered, danglingRef];
