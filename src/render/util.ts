/** 렌더러 공용 도우미: 이스케이프, 상태·종류 라벨, 검사 이름. 모두 순수 함수. */
import { CHECK_BY_ID } from '../checks/catalog.js';
import type { EntityType, SkipReason, ViewModel } from '../core/types.js';

export type VMStatus = 'candidate' | 'confirmed' | 'rejected' | 'recheck';

export function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

/**
 * Markdown 본문에 넣을 동적 글(인용·제목·이유). 강조·링크·코드·표·HTML로 읽힐 글자를 역슬래시로 막고
 * `&`는 문자 참조로 읽히지 않게 `&amp;`로, 줄바꿈은 빈칸으로 바꾼다.
 */
export function mdText(s: unknown): string {
  return String(s ?? '')
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/[\\`*_[\]<>|~#]/g, (c) => `\\${c}`);
}

/**
 * `<script type="application/json">` 안에 넣을 JSON. `<`를 \u003c로 바꿔 `</script>`·`<!--`로 끊기지 않게 하고,
 * U+2028/2029도 이스케이프한다.
 */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Mermaid 따옴표 라벨 안의 텍스트. 따옴표·꺾쇠·#·백틱·중괄호를 엔티티 코드로 바꾸고 줄바꿈은 `<br/>`로.
 * 결과는 `"..."` 안에 그대로 넣는다.
 */
export function mermaidText(s: unknown, max = 60): string {
  let t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length > max) t = `${t.slice(0, max - 1)}…`;
  return t
    .replace(/#/g, '#35;')
    .replace(/"/g, '#quot;')
    .replace(/</g, '#lt;')
    .replace(/>/g, '#gt;')
    .replace(/`/g, '#96;')
    .replace(/\{/g, '#123;')
    .replace(/\}/g, '#125;')
    .replace(/\|/g, '#124;');
}

/** Mermaid 노드 id: ASCII만. 원래 id에서 영숫자만 남기고, 겹치면 번호를 붙인다. */
export function makeIdMaker(prefix: string): (key: string) => string {
  const map = new Map<string, string>();
  const used = new Set<string>();
  return (key: string) => {
    const hit = map.get(key);
    if (hit) return hit;
    let base = `${prefix}${key.replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`;
    if (base === prefix || /^\d/.test(base)) base = `${prefix}${map.size + 1}`;
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}_${i}`;
    used.add(id);
    map.set(key, id);
    return id;
  };
}

export const STATUS_LABEL: Record<VMStatus, string> = {
  candidate: '미확정',
  confirmed: '확정',
  rejected: '제외',
  recheck: '재확인 필요',
};

export const ENTITY_TYPE_LABEL: Record<EntityType, string> = {
  character: '인물',
  faction: '세력',
  place: '장소',
  rule: '세계 규칙',
  item: '물건',
  term: '용어',
};

export const EDGE_KIND_LABEL: Record<string, string> = {
  relation: '관계',
  membership: '소속',
  location: '위치',
  ownership: '소유',
  'rule-applies-to': '규칙 적용',
};

export const SKIP_REASON_LABEL: Record<SkipReason | string, { text: string; fix: string }> = {
  unreadable: { text: '문서를 열 수 없어요', fix: '파일을 다시 저장하거나 형식을 확인해 주세요.' },
  'no-permission': { text: '문서를 볼 권한이 없어요', fix: '문서 공유 권한을 확인해 주세요.' },
  'answer-pending': { text: '질문의 답을 기다리고 있어요', fix: '질문함의 질문에 답하면 검사할 수 있어요.' },
  'missing-input': { text: '검사에 필요한 설정이 없어요', fix: '설정집이나 줄거리에 해당 내용을 적어 주세요.' },
  budget: { text: '분량 한도로 멈췄어요', fix: '"이어서 검수"라고 말해 주세요.' },
  'upstream-failed': { text: '앞 단계 검사가 끝나지 않았어요', fix: '앞 단계를 먼저 마치면 이어서 검사해요.' },
  'needs-model-judgment': { text: 'AI가 원문을 읽고 판단하기 전이에요', fix: '"이어서 검수"라고 말하면 AI가 원문을 읽고 판단해요.' },
};

export function skipReasonLabel(reason: string | undefined): { text: string; fix: string } {
  if (!reason) return { text: '사유가 적히지 않았어요', fix: '' };
  return SKIP_REASON_LABEL[reason] ?? { text: `검사하지 못했어요(${reason})`, fix: '' };
}

/** 검사 id → 한국어 이름(카탈로그에 없으면 id 그대로). */
export function checkTitle(id: string): string {
  return CHECK_BY_ID.get(id)?.title ?? id;
}

/** 검사 id의 축 접두어(`timeline.travel-time` → `timeline`). */
export function checkAxis(id: string): string {
  return id.split('.')[0] ?? id;
}

export const AXIS_LABEL: Record<string, string> = {
  character: '인물', relation: '관계', faction: '세력', place: '장소', rule: '세계 규칙', item: '물건',
  timeline: '타임라인', knowledge: '지식·공개', promise: '복선', term: '용어·호칭', style: '문장',
  structure: '흐름', entity: '엔티티', source: '원문',
};

export function chapterLabel(vm: ViewModel, no: number | undefined | null): string {
  if (!no) return '';
  const c = vm.chapters.find((x) => x.no === no);
  return c?.title ? `${no}화 「${c.title}」` : `${no}화`;
}

export function locatorLabel(loc: { doc: string; chapter?: number | undefined; paragraph?: number | undefined }): string {
  const doc = loc.doc.replace(/\.(md|txt)$/i, '');
  return `${doc}${loc.paragraph ? ` ${loc.paragraph}문단` : ''}`;
}

export function entityName(vm: ViewModel, id: string): string {
  return vm.entities.find((e) => e.id === id)?.name ?? vm.events.find((e) => e.id === id)?.title ?? vm.promises.find((p) => p.id === id)?.title ?? id;
}

/** W-05 파일명 규칙(두 OS 공통 최소집합). */
export function safeFileName(name: string): string {
  let s = name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(s)) s = `_${s}`;
  while (s.length > 255) s = s.slice(0, -1);
  return s || '_';
}
