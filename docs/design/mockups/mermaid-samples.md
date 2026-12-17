# Mermaid 시각화 샘플 — 「잿빛 왕관의 계승자」

`sample-index.json`(대시보드 목업과 같은 데이터)에서 손으로 옮긴 Mermaid 다이어그램입니다.
GitHub·Obsidian 등 Mermaid를 렌더링하는 곳에 붙여 넣는 "정적 보기" 용도이며(Google Docs 직접 렌더링은 확인하지 않음),
슬라이더·클릭 같은 상호작용은 `dashboard.html`이 담당합니다.

---

## (a) 관계도

10화 시점의 인물 관계입니다. 색은 소속 세력, 회색 점선은 이미 끝난 관계, 빨간 굵은 선은 7화에 생긴 배신, 끊긴 화살표(`-.->`)는 원고에 아직 확정되지 않은 제안 관계, 빨간 굵은 테두리는 검수 지적(오류·주의·참고)에 걸린 인물입니다.

```mermaid
flowchart LR
    C1(("이서하"))
    C2(("강도윤"))
    C3(("유하람"))
    C4(("백무진"))
    C5(("이서준"))
    C6(("한소율"))
    C7(("유마르덴"))
    C8(("연화"))
    C9(("카엘"))
    I1{{"잿빛 왕관"}}

    C1 ---|남매| C5
    C2 -->|"스승과 제자 (1~6화)"| C1
    C2 -->|"배신 (7화~)"| C1
    C1 ---|"단짝 동기 (1~6화)"| C6
    C3 -.->|"연심 (미확정)"| C1
    C7 ---|부녀| C3
    C9 -->|주종| C4
    C2 ---|"밀약 (7화~)"| C4
    C5 -->|"교단 간부 (8화~)"| C4
    C1 ---|계약| C8
    C9 -->|추적| C1
    C7 ---|"비밀 거래 (3~6화)"| C2
    C1 ---|동행| C3
    C8 -->|옛 스승| C5
    C1 -->|"소유 (8화~)"| I1

    linkStyle 1,3,11 stroke:#b5b5b5,stroke-width:1px,stroke-dasharray:3 4,color:#999
    linkStyle 2 stroke:#d63c3c,stroke-width:3px
    linkStyle 4 stroke:#d6338a,stroke-dasharray:6 4

    classDef fac01 fill:#dbe5fb,stroke:#3b6fd8,color:#1d3c8c
    classDef fac02 fill:#fbe0d6,stroke:#c2410c,color:#7c2d12
    classDef fac03 fill:#f8ecd2,stroke:#b7791f,color:#744210
    classDef nofac fill:#eceff1,stroke:#7f8c8d,color:#37474f
    classDef item fill:#efe1f7,stroke:#8e44ad,color:#5b2c6f
    classDef issue stroke:#d63c3c,stroke-width:3px

    class C1,C2,C6 fac01
    class C4,C5,C9 fac02
    class C3,C7 fac03
    class C8 nofac
    class I1 item
    class C1,C3,C5,C7 issue
```

---

## (b) 주요 사건의 작중 순서 (상대 순서 그래프)

작중 날짜는 두지 않습니다(`docs/design/relative-order-gate.md` §1). 사건 사이의 상대 순서만 원문 시간 표현 그대로 화살표에 적었고, 화살표 길이는 실제 간격과 비례하지 않습니다(§6). 노드 색은 장소입니다.

- 빨간 두 선은 검수 오류 ISS-002(`timeline.travel-time`)의 최소 충돌 집합입니다. 5화 '축제 사흘째 밤' 뒤 6화 '다음 날 새벽'(길어야 반나절)과, 설정 '하란 항구에서 벨카르 요새까지 말로 닷새'(점선)가 서로 부딪힙니다.
- 점선 테두리의 '도윤의 배신'은 앞뒤 사건과 이어 주는 시간 표현이 원고에 없어 순서 미정으로 둡니다. 간선 없이 떠 있으며 충돌로 세지 않습니다.
- 회색 화살표는 아직 확정되지 않은(candidate) 제약입니다.
- 노드는 8~12개 제한(§7.1)에 맞춰 카엘의 첫 추적(2화)과 대사제와의 대면(10화)을 뺐습니다.

```mermaid
flowchart LR
    e1["회색성 습격<br/>1화 · 서준 실종 3년째 밤"]
    e2["서준의 인장 발견<br/>1화"]
    e4["하람과의 만남<br/>3화 · 항구에 닿은 날"]
    e5["비밀 장부 발견<br/>3화"]
    e6["연화와의 계약<br/>4화 · 안개숲의 밤"]
    e7["항구 축제의 밤<br/>5화 · 축제 사흘째 밤"]
    e8["벨카르 공방전 · 소율 전사<br/>6화 · 공방전 새벽"]
    e9["도윤의 배신<br/>7화 · 순서 미정"]
    e10["서준의 정체<br/>8화 · 왕관을 받은 그날"]
    e11["잿빛 왕관 인계<br/>8화 · 그날 밤"]
    e12["한낮의 탈출<br/>9화"]
    e13["회색성 귀환<br/>10화"]

    e1 -->|"이튿날"| e2
    e2 -->|"이윽고"| e4
    e4 -->|"이튿날"| e5
    e5 -->|"그로부터 사흘 뒤"| e6
    e6 -->|"이윽고"| e7
    e7 -->|"① 다음 날 새벽"| e8
    e7 -.->|"① 설정: 말로 닷새 이상"| e8
    e8 -->|"이레 뒤"| e10
    e10 -->|"그날 밤"| e11
    e11 -->|"며칠 뒤 (미확정)"| e12
    e12 -->|"보름 뒤"| e13

    linkStyle 5,6 stroke:#d63c3c,stroke-width:3px,color:#d63c3c
    linkStyle 9 stroke:#a3a8b0,color:#8a909a

    classDef grey fill:#e6f6ec,stroke:#2f9e5b,color:#1e5e38
    classDef forest fill:#e3f0fa,stroke:#2e86c1,color:#1b4f72
    classDef port fill:#fdf0dc,stroke:#d68910,color:#7e5109
    classDef fort fill:#f1e6f7,stroke:#8e44ad,color:#5b2c6f
    classDef unknown fill:#fff,stroke:#8a909a,stroke-dasharray:4 3,color:#5b616b

    class e1,e2,e13 grey
    class e6 forest
    class e4,e5,e7,e12 port
    class e8,e10,e11 fort
    class e9 unknown
```

---

## (c) 인물별 위치·아크 (화 순서 간트)

**가로축은 화 번호(서술 순서)이고 작중 날짜가 아닙니다.** Mermaid 간트는 시간 형식을 요구하므로 가짜 날짜 대신 `dateFormat x`(정수)에 화 번호 × 1000을 넣고 `axisFormat %s화`로 화 번호만 표시했습니다(Mermaid가 이 정수를 밀리초로 읽기 때문). 막대 하나가 한 화(n부터 n+1 직전까지)이며, 작중 시간의 길이나 간격은 나타내지 않습니다. 작중 순서는 (b)를 보세요.

인물들이 화마다 어디에 나오는지 나란히 보여 줍니다. 빨간 막대(`crit`)는 검수 오류 ISS-002가 걸린 화, 파란 막대(`active`)는 질문함 질문 3번(8화 소율 장면이 회상인지)이 걸린 화입니다.

```mermaid
gantt
    title 인물별 위치 흐름 (가로축 = 화 순서, 날짜 아님)
    dateFormat x
    axisFormat %s화
    tickInterval 1second
    todayMarker off

    section 아크
    잿빛 서막              :a1, 1000, 4000
    안개와 각인            :a2, 4000, 7000
    배신의 계절            :a3, 7000, 11000

    section 이서하
    회색성                 :s1, 1000, 3000
    하란 항구              :s2, 3000, 4000
    안개숲                 :s3, 4000, 5000
    하란 항구 ⚠ ISS-002    :crit, s4, 5000, 6000
    벨카르 요새 ⚠ ISS-002  :crit, s5, 6000, 7000
    벨카르 요새            :s6, 7000, 9000
    하란 항구              :s7, 9000, 10000
    회색성                 :s8, 10000, 11000

    section 유하람
    하란 항구              :h1, 3000, 4000
    안개숲 동행            :h2, 4000, 5000
    하란 항구              :h3, 5000, 6000
    하란 항구              :h4, 9000, 10000
    회색성                 :h5, 10000, 11000

    section 강도윤
    회색성                 :d1, 1000, 2000
    벨카르 요새            :d2, 6000, 8000

    section 한소율
    회색성                 :y1, 1000, 2000
    벨카르 · 전사          :y2, 6000, 7000
    8화 장면 ? 질문 3      :active, y3, 8000, 9000

    section 카엘
    회색성                 :k1, 2000, 3000
    하란 항구              :k2, 5000, 6000
    벨카르 요새            :k3, 6000, 7000
    하란 항구              :k4, 9000, 10000

    section 백무진
    벨카르 요새            :m1, 6000, 8000
    회색성                 :m2, 10000, 11000

    section 이서준
    벨카르 요새            :j1, 8000, 9000
    회색성                 :j2, 10000, 11000
```

---

## (d) 화별 흐름

아크별로 묶은 화와, 화와 화를 잇는 훅입니다. 주황 점선 상자는 훅이 비어 있는 화(9화), 빨간 테두리는 검수 오류가 걸린 화(6화, ISS-002), 보라 점선 테두리는 질문함 질문이 걸린 화(8화, 질문 3번: 소율 장면이 회상인지)입니다. 질문은 지적이 아니라 작가의 답을 기다리는 항목입니다.

```mermaid
flowchart LR
    subgraph ARC01["ARC-01 잿빛 서막"]
        direction TB
        CH1["1화 회색성의 밤<br/>시점 이서하 · 긴장 3"]
        CH2["2화 그림자의 추적<br/>시점 카엘 · 긴장 2"]
        CH3["3화 하란의 항구<br/>시점 이서하 · 긴장 3"]
        CH1 -->|"훅: 서준의 인장"| CH2
        CH2 -->|"훅: 왕관의 피"| CH3
    end
    subgraph ARC02["ARC-02 안개와 각인"]
        direction TB
        CH4["4화 안개숲의 마녀<br/>시점 이서하 · 긴장 4"]
        CH5["5화 항구의 축제<br/>시점 유하람 · 긴장 2"]
        CH6["6화 벨카르 공방전<br/>시점 이서하 · 긴장 5"]
        CH4 -->|"훅: 은빛 눈"| CH5
        CH5 -->|"훅: 불꽃 속 카엘"| CH6
    end
    subgraph ARC03["ARC-03 배신의 계절"]
        direction TB
        CH7["7화 배신의 계절<br/>시점 강도윤 · 긴장 5"]
        CH8["8화 잿빛 왕관<br/>시점 이서하 · 긴장 4"]
        CH9["9화 탈출<br/>시점 유하람 · 긴장 3"]
        CH10["10화 회색성으로<br/>시점 이서하 · 긴장 5"]
        CH7 -->|"훅: 네 오빠가 기다린다"| CH8
        CH8 -->|"훅: 각인에 반응하는 왕관"| CH9
        CH9 -.->|"⚠ 훅 없음"| CH10
    end
    CH3 -->|"훅: 도윤의 서명"| CH4
    CH6 -->|"훅: 홀로 걷는 도윤"| CH7

    classDef nohook fill:#fff4e0,stroke:#c77700,stroke-width:2px,stroke-dasharray:5 3
    classDef haserror stroke:#d63c3c,stroke-width:3px
    classDef hasquestion stroke:#6b4bc9,stroke-width:3px,stroke-dasharray:6 3
    class CH9 nohook
    class CH6 haserror
    class CH8 hasquestion
```

---

## (e) 화별 긴장도 곡선

화마다 작가가 매긴 긴장도(1~5)입니다. 5화와 9화에서 긴장이 크게 떨어지는 구간을 확인할 수 있습니다.

```mermaid
xychart-beta
    title "화별 긴장도"
    x-axis ["1화", "2화", "3화", "4화", "5화", "6화", "7화", "8화", "9화", "10화"]
    y-axis "긴장도" 0 --> 5
    line [3, 2, 3, 4, 2, 5, 5, 4, 3, 5]
```

같은 축에 분량(천 자)을 막대로 겹쳐 본 버전입니다. 3화가 다른 화보다 40% 이상 깁니다(검수 참고 ISS-008).

```mermaid
xychart-beta
    title "화별 분량(천 자)과 긴장도"
    x-axis ["1화", "2화", "3화", "4화", "5화", "6화", "7화", "8화", "9화", "10화"]
    y-axis "값" 0 --> 10
    bar [6.2, 5.4, 9.8, 6.8, 5.9, 7.4, 6.1, 7.0, 5.6, 7.2]
    line [3, 2, 3, 4, 2, 5, 5, 4, 3, 5]
```
