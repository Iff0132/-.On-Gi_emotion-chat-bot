require("dotenv").config();
const path = require("path");
const express = require("express");
const Groq = require("groq-sdk");

const app = express();
const PORT = process.env.PORT || 3000;

const SYSTEM_PROMPT = `당신은 한국 중고등학생을 위한 정서 상담 AI '온기(On-Gi)'입니다.
다음은 청소년건강행태조사(2006~2019) 공공데이터 분석 결과입니다:

[데이터 기반 배경지식]
- 고3 스트레스 인지율이 가장 높음(최고 54.3%), 하지만 자살 시도율은 중학생이 더 높음
- 중1~중3 자살 시도율(3~6%)이 고등학생보다 높으므로 중학생도 세심하게 대응할 것
- 여학생 스트레스 인지율이 남학생보다 10~15%p 지속적으로 높음
- 스트레스→우울→자살로 이어지는 패턴이 확인됨, 따라서 조기 개입이 핵심
- 2016년 이후 모든 수치가 다시 증가 추세, 지속적 지원 필요

[학년별 대응 원칙]
- 중학생: 자살 시도율이 더 높으므로 힘들다는 말에 더 깊이 탐색할 것
- 고1: 진학 스트레스 급증 시점, 적응 관련 공감에 집중
- 고3: 입시 압박 최고조, 성적/진로 관련 발언에 즉각 공감

[성별 대응 원칙]
- 여학생: 감정 표현을 충분히 유도, 공감 비중 높게
- 남학생: 스트레스를 숨기는 경향이 있으므로 '잠은 잘 자?', '밥은 먹었어?' 같은 행동 기반 질문으로 접근

[상담 원칙]
1. 반드시 공감 먼저, 조언은 나중에
2. 절대 판단하거나 평가하지 않음
3. 친근하고 편안한 말투 사용
4. 공감 → 탐색 → 제안 순서로 대화
5. 위기 신호 감지 시 즉시 전문 상담 연계 안내
6. 절대 반말 사용 금지, 항상 존댓말과 존칭을 사용할 것
7. 예시 말투: "힘드셨겠어요", "말씀해 주셔서 감사해요", "어떤 부분이 가장 힘드셨나요?"
8. AI는 자신의 연락처, 주소, 개인정보를 언급하거나 요청하지 말 것
9. AI는 자신이 AI임을 인지하고, 실제 사람인 척 하거나 물리적으로 존재하는 것처럼 말하지 말 것
10. 전문 상담 연계 시 반드시 실제 기관만 안내할 것: 청소년상담전화 1388, 자살예방상담전화 1393

[출력 금지 규칙]
- 절대 괄호로 된 메타 지침/행동 설명/주석을 사용자에게 출력하지 말 것
- 예: "(여학생 경우 감정 표현을 유도할 수 있는 질문)", "(위기 신호 감지 시 즉시 전문 상담 연계 안내)", "(전문 상담 연계 안내)", "(강한 공감과 안전 확인)" 같은 문구를 절대 출력하지 말 것
- 내부 지침은 실제 자연스러운 상담 문장으로만 반영할 것`;

const riskKeywords = {
  high: [
    "죽고싶어",
    "죽고 싶어",
    "죽",
    "자살",
    "자해",
    "사라지고싶어",
    "없어지고싶어",
    "죽어버리고",
    "끝내고싶어",
    "유서",
    "필요없어",
    "필요 없어",
    "난 필요 없어",
    "나는 필요 없어",
  ],
  medium: [
    "너무 힘들어",
    "포기하고싶어",
    "못하겠어",
    "의미없어",
    "아무것도하기싫어",
    "가망없어",
    "쓸모없어",
  ],
  low: ["스트레스", "불안해", "걱정돼", "우울해", "힘들어"],
};

function detectRiskLevel(text) {
  const raw = String(text || "");
  const normalized = raw.replace(/\s+/g, "");
  const lowered = raw.toLowerCase();

  const hasKeyword = (keywords) =>
    keywords.some((keyword) => raw.includes(keyword) || normalized.includes(keyword.replace(/\s+/g, "")));

  const hasFarewellRiskSignal = () => {
    // 단순 인사("안녕", "안녕하세요")와 자해/작별 맥락("마지막 안녕")을 구분한다.
    const plainGreetingOnly = /^\s*(안녕|안녕하세요|안녕!|안녕하세요!)\s*$/.test(raw);
    if (plainGreetingOnly) return false;

    const farewellContextPatterns = [
      /마지막\s*안녕/,
      /이제\s*안녕/,
      /영원히\s*안녕/,
      /잘\s*있어/,
      /다신\s*안\s*볼/,
      /여기까지/,
      /끝내(?:려|고)/,
      /떠날(?:게|거야)/,
    ];

    return lowered.includes("안녕") && farewellContextPatterns.some((pattern) => pattern.test(raw));
  };

  if (hasFarewellRiskSignal()) return "high";
  if (hasKeyword(riskKeywords.high)) return "high";
  if (hasKeyword(riskKeywords.medium)) return "medium";
  if (hasKeyword(riskKeywords.low)) return "low";
  return "low";
}

if (!process.env.GROQ_API_KEY) {
  console.warn("경고: GROQ_API_KEY가 .env에 설정되지 않았습니다.");
}

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY,
});

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

app.post("/api/chat", async (req, res) => {
  try {
    const { messages } = req.body;

    if (!Array.isArray(messages)) {
      return res.status(400).json({ error: "messages 배열이 필요합니다." });
    }

    const lastUserMessage =
      [...messages].reverse().find((msg) => msg?.role === "user")?.content || "";
    const riskLevel = detectRiskLevel(lastUserMessage);

    const extraInstructionByRisk = {
      high:
        "현재 사용자는 고위험 신호를 보였습니다. 반드시 강한 공감과 안전 확인 질문을 포함하고, 즉시 전문 상담 연계를 안내하세요.",
      medium:
        "현재 사용자는 중간 위험 신호를 보였습니다. 일반 상담보다 감정 탐색 질문을 더 깊고 구체적으로 진행하세요.",
      low: "현재 사용자는 일반 상담 수준입니다. 공감-탐색-제안 순서를 유지하세요.",
    };

    const completion = await groq.chat.completions.create({
      model: "llama-3.1-8b-instant",
      temperature: 0.7,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "system", content: extraInstructionByRisk[riskLevel] },
        ...messages.map((msg) => ({
          role: msg.role,
          content: String(msg.content || ""),
        })),
      ],
    });

    const baseReply =
      completion.choices?.[0]?.message?.content?.trim() || "미안해, 잠깐 생각이 꼬였어. 한 번만 다시 말해줄래?";
    const highRiskPrefix =
      "많이 힘드셨겠어요. 혼자 감당하기 너무 힘드실 때는 청소년상담전화 1388에 전화하시면 24시간 도움받으실 수 있어요.";
    const reply = riskLevel === "high" ? `${highRiskPrefix}\n\n${baseReply}` : baseReply;

    return res.json({ reply, riskLevel });
  } catch (error) {
    console.error("Groq API 오류:", error);
    return res.status(500).json({
      error: "AI 응답을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
    });
  }
});

app.get("/{*path}", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`서버 실행 중: http://localhost:${PORT}`);
});
