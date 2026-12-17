import { promises as fs } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeText } from '../src/core/hash.js';
import { verifyQuote } from '../src/core/locator.js';
import { CheckDefSchema, QuestionKindSchema } from '../src/core/types.js';
import { FIXTURE } from './helpers.js';

interface Expected {
  issues: { id: string; checkId: string; chapter: number; outcome: string; questionKind?: string; evidence: { doc: string; quote: string }[] }[];
}

describe('fixtures/달의-성/.expected.json', () => {
  it('심은 문제 8가지가 모두 있고, 모든 근거 인용이 원문에 글자 그대로 있다', async () => {
    const expected = JSON.parse(await fs.readFile(path.join(FIXTURE, '.expected.json'), 'utf8')) as Expected;
    const checks = expected.issues.map((i) => i.checkId).sort();
    expect(checks).toEqual([
      'entity.alias-collision',
      'promise.no-payoff-plan',
      'rule.condition-violation',
      'term.honorific-change',
      'term.spelling-variant',
      'timeline.flashback-marker',
      'timeline.knowledge-before-use',
      'timeline.travel-time',
    ]);
    for (const issue of expected.issues) {
      expect(CheckDefSchema.shape.id.safeParse(issue.checkId).success, issue.checkId).toBe(true);
      if (issue.questionKind) expect(QuestionKindSchema.safeParse(issue.questionKind).success).toBe(true);
      for (const ev of issue.evidence) {
        const text = normalizeText(await fs.readFile(path.join(FIXTURE, ...ev.doc.split('/')), 'utf8'));
        const v = verifyQuote(text, ev.quote);
        expect(v.ok, `${issue.id} ${ev.doc}: ${ev.quote}`).toBe(true);
      }
    }
  });

  it('원고 5화가 각각 1,200~2,000자다', async () => {
    for (let n = 1; n <= 5; n++) {
      const t = normalizeText(await fs.readFile(path.join(FIXTURE, '원고', `${n}화.md`), 'utf8'));
      expect(t.length, `${n}화`).toBeGreaterThanOrEqual(1200);
      expect(t.length, `${n}화`).toBeLessThanOrEqual(2000);
    }
  });
});
