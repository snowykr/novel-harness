import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { computeIndex } from '../../core/index-build.js';
import { labelOf, observationLocators } from '../../core/ledger.js';
import { NhError } from '../../core/errors.js';
import { blockedByUnconfirmed } from '../../checks/blocked.js';
import { loadFindings } from '../../checks/engine.js';
import { OBSERVATION_AXES, ObservationStatusSchema, type Observation, type ObservationStatus } from '../../core/types.js';
import { guarded, okResult, workspaceArg, type ToolContext } from '../context.js';

const AXIS_LABEL: Record<Observation['axis'], string> = {
  entity: '등장 요소',
  fact: '사실',
  relation: '관계',
  event: '사건',
  orderConstraint: '순서',
  knowledge: '앎',
  promise: '복선',
  chapterCard: '화 카드',
  arc: '아크',
  premise: '전제',
  honorific: '호칭',
  styleSample: '문체',
};

const STATUS_LABEL: Record<ObservationStatus, string> = {
  candidate: '미확정',
  confirmed: '확정',
  rejected: '기각',
  recheck: '재확인 필요',
};

function searchText(o: Observation): string {
  const parts = [labelOf(o)];
  if (o.axis === 'entity') parts.push(...o.aliases);
  if (o.axis === 'relation') parts.push(o.a, o.b);
  if (o.axis === 'fact') parts.push(o.subject);
  if (o.axis === 'event') parts.push(...o.participants);
  return parts.join(' ').normalize('NFC');
}

export function register(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'nh_observations',
    {
      title: '설정 후보 보기 / List observations',
      description:
        '추출된 설정 후보(관찰)를 상태·종류·이름으로 골라 근거 인용과 함께 보여 준다. 확정 전에 작가에게 보여 줄 목록과 ' +
        'nh_confirm에 그대로 넘길 expectedDocVersions를 돌려준다. 마지막 검수에서 미확정 설정 때문에 의심으로 남은 지적(blockedFindings, 확정되면 오류·주의가 될 수 있는 것)을 ' +
        '영향 큰 순으로 먼저 주고, 그 지적을 막는 후보를 목록 맨 앞에 둔다(items[].unblocks). 읽기 전용. ' +
        '/ List observations with evidence quotes, filtered by status/axis/name; returns expectedDocVersions for nh_confirm. Read-only.',
      inputSchema: {
        workspace: workspaceArg,
        status: ObservationStatusSchema.optional().describe('candidate|confirmed|rejected|recheck'),
        axis: z.enum(OBSERVATION_AXES).optional(),
        query: z.string().optional().describe('이름·별칭·라벨 검색어 / Name or label substring'),
        ids: z.array(z.string().min(1)).optional().describe('특정 관찰 id만 / Only these ids'),
        limit: z.number().int().min(1).max(200).optional().describe('최대 개수(기본 30) / Max items (default 30)'),
      },
      annotations: { readOnlyHint: true },
    },
    guarded(async ({ workspace, status, axis, query, ids, limit }) => {
      const ws = await ctx.resolveWorkspace(workspace);
      const idx = await computeIndex(ws);
      const idSet = ids ? new Set(ids) : null;
      const q = query?.trim().normalize('NFC');
      const matched = idx.observations.filter(
        (o) =>
          (!idSet || idSet.has(o.id)) &&
          (!status || o.status === status) &&
          (!axis || o.axis === axis) &&
          (!q || searchText(o).includes(q)),
      );
      if (idSet) {
        const missing = [...idSet].filter((id) => !matched.some((o) => o.id === id));
        if (missing.length > 0 && !status && !axis && !q) {
          throw new NhError('obs-not-found', `찾지 못한 항목이 있어요: ${missing.join(', ')}`);
        }
      }
      // 미확정 설정에 막힌 지적(마지막 검수 기준, 지금 상태로 다시 셈)과 그 지적을 막는 후보를 먼저.
      const file = await loadFindings(ws);
      const blocked = blockedByUnconfirmed(file?.findings ?? [], idx);
      const rank = new Map(blocked.blockers.map((b, i) => [b.observation.id, i] as const));
      const ordered = [...matched].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
      const shown = ordered.slice(0, limit ?? 30);
      const expectedDocVersions: Record<string, string> = {};
      let mixed = false;
      const items = shown.map((o) => {
        const locs = observationLocators(o);
        for (const l of locs) {
          if (expectedDocVersions[l.doc] !== undefined && expectedDocVersions[l.doc] !== l.version) mixed = true;
          expectedDocVersions[l.doc] = l.version;
        }
        return {
          id: o.id,
          axis: o.axis,
          kind: AXIS_LABEL[o.axis],
          label: labelOf(o),
          status: o.status,
          statusLabel: STATUS_LABEL[o.status],
          stale: idx.meta[o.id]?.stale ?? false,
          ...(rank.has(o.id)
            ? { unblocks: blocked.blockers[rank.get(o.id)!]!.findings.map((bf) => ({ title: bf.finding.title, ifConfirmed: bf.ifConfirmed, ...(bf.finding.chapter ? { chapter: bf.finding.chapter } : {}) })) }
            : {}),
          ...(o.note ? { note: o.note } : {}),
          evidence: locs.map((l) => ({
            doc: l.doc,
            ...(l.chapter !== undefined ? { chapter: l.chapter } : {}),
            ...(l.paragraph !== undefined ? { paragraph: l.paragraph } : {}),
            quote: l.quote,
            version: l.version,
            current: idx.docVersions[l.doc] === l.version,
          })),
        };
      });
      const lines = items.map((it) => {
        const e = it.evidence[0];
        const where = e ? `${e.chapter !== undefined ? `${e.chapter}화` : e.doc}${e.paragraph !== undefined ? ` ${e.paragraph}문단` : ''} “${e.quote}”` : '';
        const warn = it.stale || it.evidence.some((x) => !x.current) ? ' (근거 문서가 바뀌었어요)' : '';
        const gate = it.unblocks ? ` ← 확정하면 판정이 정해져요(${it.unblocks.map((u) => u.title).slice(0, 2).join(', ')}${it.unblocks.length > 2 ? ` 외 ${it.unblocks.length - 2}건` : ''})` : '';
        return `· [${it.statusLabel}] ${it.label} (${it.kind}) — ${where}${warn}${gate}`;
      });
      const head = matched.length > shown.length ? `${matched.length}건 중 ${shown.length}건` : `${matched.length}건`;
      const shownIds = new Set(matched.map((o) => o.id));
      const relevant = blocked.findings.filter((bf) => bf.blockers.some((o) => shownIds.has(o.id)));
      const blockedLines = relevant.map(
        (bf) =>
          `· [의심 → 확정되면 ${bf.ifConfirmed}] ${bf.finding.title}${bf.finding.chapter ? ` (${bf.finding.chapter}화)` : ''} — 확인할 설정 ${bf.blockers.length}건: ${bf.blockers.map((o) => labelOf(o)).join(' / ')}`,
      );
      const blockedText = blockedLines.length ? `확정하면 판정이 정해지는 지적 ${blockedLines.length}건(영향 큰 순)\n${blockedLines.join('\n')}\n\n` : '';
      return okResult(matched.length ? `${blockedText}설정 후보 ${head}\n${lines.join('\n')}` : '조건에 맞는 설정 후보가 없어요.', {
        total: matched.length,
        blockedFindings: relevant.map((bf) => ({
          title: bf.finding.title,
          severity: bf.finding.severity,
          ifConfirmed: bf.ifConfirmed,
          ...(bf.finding.chapter ? { chapter: bf.finding.chapter } : {}),
          why: bf.finding.why,
          needs: bf.blockers.map((o) => ({ id: o.id, label: labelOf(o), kind: AXIS_LABEL[o.axis] })),
        })),
        items,
        ...(mixed ? { mixedVersions: true } : { expectedDocVersions }),
        counts: idx.counts,
      });
    }),
  );
}
