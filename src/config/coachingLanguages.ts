export type CoachingLanguageCode =
  | 'en-US'
  | 'en-NG'
  | 'fr-FR'
  | 'es-ES'
  | 'pt-BR'
  | 'de-DE'
  | 'hi-IN'
  | 'ar-SA'
  | 'zh-CN'
  | 'ja-JP'
  | 'ko-KR'
  | 'it-IT'
  | 'tr-TR'
  | 'sw-KE'
  | 'id-ID';

export interface CoachingUiPhrases {
  silenceNudgeLobby: string;
  silenceNudgePersona: string;
  askInCoachLang: string;
  askInCoachLangLobby: string;
  lobbyReturn: string;
  callbackClosing: (delaySeconds: number) => string;
  repeatHint: string;
  turnSnag: string;
}

export interface CoachingLanguageDefinition {
  code: CoachingLanguageCode;
  name: string;
  nativeName: string;
  edgeMaleVoice: string;
  edgeFemaleVoice: string;
  googleVoice: string;
  amazonVoice: string;
  buildEntranceCoachingLine: (personaName: string, targetLangName: string) => string | null;
  uiPhrases: CoachingUiPhrases;
}

export const DEFAULT_COACHING_LANGUAGE: CoachingLanguageCode = 'en-US';

const TARGET_LANG_NAMES: Record<CoachingLanguageCode, Record<string, string>> = {
  'en-US': { Japanese: 'Japanese', Spanish: 'Spanish', 'Mandarin Chinese': 'Mandarin Chinese' },
  'en-NG': { Japanese: 'Japanese', Spanish: 'Spanish', 'Mandarin Chinese': 'Mandarin Chinese' },
  'fr-FR': { Japanese: 'japonais', Spanish: 'espagnol', 'Mandarin Chinese': 'mandarin' },
  'es-ES': { Japanese: 'japonés', Spanish: 'español', 'Mandarin Chinese': 'mandarín' },
  'pt-BR': { Japanese: 'japonês', Spanish: 'espanhol', 'Mandarin Chinese': 'mandarim' },
  'de-DE': { Japanese: 'Japanisch', Spanish: 'Spanisch', 'Mandarin Chinese': 'Mandarin' },
  'hi-IN': { Japanese: 'जापानी', Spanish: 'स्पेनिश', 'Mandarin Chinese': 'मंदारिन' },
  'ar-SA': { Japanese: 'اليابانية', Spanish: 'الإسبانية', 'Mandarin Chinese': 'الصينية المندرين' },
  'zh-CN': { Japanese: '日语', Spanish: '西班牙语', 'Mandarin Chinese': '中文' },
  'ja-JP': { Japanese: '日本語', Spanish: 'スペイン語', 'Mandarin Chinese': '中国語' },
  'ko-KR': { Japanese: '일본어', Spanish: '스페인어', 'Mandarin Chinese': '중국어' },
  'it-IT': { Japanese: 'giapponese', Spanish: 'spagnolo', 'Mandarin Chinese': 'cinese mandarino' },
  'tr-TR': { Japanese: 'Japonca', Spanish: 'İspanyolca', 'Mandarin Chinese': 'Mandarin Çincesi' },
  'sw-KE': { Japanese: 'Kijapani', Spanish: 'Kihispania', 'Mandarin Chinese': 'Kichina' },
  'id-ID': { Japanese: 'Bahasa Jepang', Spanish: 'Bahasa Spanyol', 'Mandarin Chinese': 'Bahasa Mandarin' },
};

function tName(code: CoachingLanguageCode, raw: string): string {
  return TARGET_LANG_NAMES[code]?.[raw] ?? raw;
}

export const COACHING_LANGUAGES: Record<CoachingLanguageCode, CoachingLanguageDefinition> = {
  'en-US': {
    code: 'en-US',
    name: 'English',
    nativeName: 'English',
    edgeMaleVoice: 'en-US-AndrewNeural',
    edgeFemaleVoice: 'en-US-AvaNeural',
    googleVoice: 'en-US-Wavenet-D',
    amazonVoice: 'Matthew-Neural',
    buildEntranceCoachingLine: () => null,
    uiPhrases: {
      silenceNudgeLobby: 'Take your time! Press 1 to 9 to pick a persona, or say which language you want.',
      silenceNudgePersona: 'Take your time—say a sentence whenever you are ready, or press 0 to ask in English.',
      askInCoachLang: 'Go ahead—ask me in English, and I will switch right back afterward.',
      askInCoachLangLobby: 'Ask me anything in English, or press 1 through 9 to choose a persona.',
      lobbyReturn: 'Back in the lobby. Press 1 to 3 for Japanese, 4 to 6 for Spanish, 7 to 9 for Mandarin—or say who you want to practice with.',
      callbackClosing: (delaySeconds) =>
        `That is a nuanced grammar distinction—I want to verify the exact usage rather than guess. I will call you back in about ${delaySeconds} seconds with the verified answer!`,
      repeatHint: 'Say a phrase first, and press pound anytime to hear it again slowly.',
      turnSnag: 'Sorry, I hit a quick snag. Say that one more time?',
    },
  },
  'en-NG': {
    code: 'en-NG',
    name: 'Nigerian English',
    nativeName: 'English (Nigeria)',
    edgeMaleVoice: 'en-NG-AbeoNeural',
    edgeFemaleVoice: 'en-NG-EzinneNeural',
    googleVoice: 'en-GB-Wavenet-D',
    amazonVoice: 'Arthur-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `I'm ${personaName}. Speak ${targetLangName} with me, and if you slip, I'll break it down clearly for you in Nigerian English.`,
    uiPhrases: {
      silenceNudgeLobby: 'No rush at all! Press 1 to 9 to pick a tutor, or tell me the language you want.',
      silenceNudgePersona: 'Take your time—say something whenever you are ready, or press 0 to ask in English.',
      askInCoachLang: 'Oya, ask me your question in English, and I will switch right back after.',
      askInCoachLangLobby: 'Ask me anything you want, or press 1 through 9 to pick a tutor.',
      lobbyReturn: 'Back in the lobby. Press 1 to 3 for Japanese, 4 to 6 for Spanish, 7 to 9 for Mandarin—or call a tutor name.',
      callbackClosing: (delaySeconds) =>
        `That grammar point is tricky, and I don't want to guess. Let me verify it properly and call you back in about ${delaySeconds} seconds!`,
      repeatHint: 'Say a phrase first, then press hash anytime to hear it again slowly.',
      turnSnag: 'Sorry, small network hiccup. Please say that again?',
    },
  },
  'fr-FR': {
    code: 'fr-FR',
    name: 'French',
    nativeName: 'Français',
    edgeMaleVoice: 'fr-FR-YvesNeural',
    edgeFemaleVoice: 'fr-FR-YvetteNeural',
    googleVoice: 'fr-FR-Neural2-B',
    amazonVoice: 'Remi-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Je suis ${personaName}. Pratique ton ${tName('fr-FR', targetLangName)} avec moi, et je te corrigerai tout de suite en français.`,
    uiPhrases: {
      silenceNudgeLobby: 'Prends ton temps. Appuie de 1 à 9 pour choisir un tuteur, ou dis la langue que tu veux.',
      silenceNudgePersona: 'Prends ton temps, dis une phrase quand tu es prêt, ou appuie sur 0 pour demander en français.',
      askInCoachLang: 'Vas-y, pose ta question en français, puis je reviendrai à la langue cible.',
      askInCoachLangLobby: 'Pose-moi une question en français, ou appuie de 1 à 9 pour choisir un tuteur.',
      lobbyReturn: 'De retour à l’accueil. 1 à 3 pour le japonais, 4 à 6 pour l’espagnol, 7 à 9 pour le mandarin.',
      callbackClosing: (delaySeconds) =>
        `C’est une nuance grammaticale délicate, je préfère vérifier plutôt que deviner. Je te rappelle dans environ ${delaySeconds} secondes avec la bonne réponse !`,
      repeatHint: 'Dis d’abord une phrase, puis appuie sur dièse pour l’entendre plus lentement.',
      turnSnag: 'Désolé, petit souci technique. Tu peux répéter ?',
    },
  },
  'es-ES': {
    code: 'es-ES',
    name: 'Spanish',
    nativeName: 'Español',
    edgeMaleVoice: 'es-ES-AlvaroNeural',
    edgeFemaleVoice: 'es-ES-ElviraNeural',
    googleVoice: 'es-ES-Neural2-B',
    amazonVoice: 'Sergio-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Soy ${personaName}. Practica tu ${tName('es-ES', targetLangName)} conmigo y te corregiré en español al momento.`,
    uiPhrases: {
      silenceNudgeLobby: 'Tómate tu tiempo. Pulsa del 1 al 9 para elegir un tutor, o dime qué idioma quieres.',
      silenceNudgePersona: 'Tómate tu tiempo, di una frase cuando quieras, o pulsa 0 para preguntar en español.',
      askInCoachLang: 'Adelante, pregúntame en español y luego seguimos practicando.',
      askInCoachLangLobby: 'Pregúntame lo que quieras en español, o pulsa del 1 al 9 para elegir tutor.',
      lobbyReturn: 'De vuelta al menú. Del 1 al 3 para japonés, del 4 al 6 para español, del 7 al 9 para mandarín.',
      callbackClosing: (delaySeconds) =>
        `Es un matiz gramatical importante y prefiero verificarlo antes que adivinar. ¡Te devuelvo la llamada en unos ${delaySeconds} segundos!`,
      repeatHint: 'Di una frase primero y pulsa almohadilla para escucharla más despacio.',
      turnSnag: 'Perdón, hubo un pequeño fallo. ¿Puedes repetirlo?',
    },
  },
  'pt-BR': {
    code: 'pt-BR',
    name: 'Portuguese',
    nativeName: 'Português',
    edgeMaleVoice: 'pt-BR-AntonioNeural',
    edgeFemaleVoice: 'pt-BR-FranciscaNeural',
    googleVoice: 'pt-BR-Neural2-B',
    amazonVoice: 'Thiago-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Eu sou ${personaName}. Pratique seu ${tName('pt-BR', targetLangName)} comigo que eu te corrijo em português na hora.`,
    uiPhrases: {
      silenceNudgeLobby: 'Fique à vontade. Aperte de 1 a 9 para escolher um tutor, ou diga o idioma.',
      silenceNudgePersona: 'Fique à vontade, fale uma frase quando estiver pronto, ou aperte 0 para perguntar em português.',
      askInCoachLang: 'Pode perguntar em português que eu volto para o idioma logo depois.',
      askInCoachLangLobby: 'Pergunte qualquer coisa em português, ou aperte de 1 a 9 para escolher um tutor.',
      lobbyReturn: 'De volta à recepção. 1 a 3 para japonês, 4 a 6 para espanhol, 7 a 9 para mandarim.',
      callbackClosing: (delaySeconds) =>
        `Essa é uma dúvida sutil de gramática e prefiro confirmar em vez de chutar. Te ligo de volta em cerca de ${delaySeconds} segundos!`,
      repeatHint: 'Fale uma frase primeiro e aperte jogo da velha para ouvir mais devagar.',
      turnSnag: 'Desculpe, tive um pequeno imprevisto. Pode repetir?',
    },
  },
  'de-DE': {
    code: 'de-DE',
    name: 'German',
    nativeName: 'Deutsch',
    edgeMaleVoice: 'de-DE-ChristophNeural',
    edgeFemaleVoice: 'de-DE-TanjaNeural',
    googleVoice: 'de-DE-Neural2-B',
    amazonVoice: 'Daniel-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Ich bin ${personaName}. Übe dein ${tName('de-DE', targetLangName)} mit mir, und ich korrigiere dich sofort auf Deutsch.`,
    uiPhrases: {
      silenceNudgeLobby: 'Lass dir Zeit. Drücke 1 bis 9 für einen Tutor oder sag die gewünschte Sprache.',
      silenceNudgePersona: 'Lass dir Zeit, sag einen Satz wenn du bereit bist, oder drücke 0 für eine Frage auf Deutsch.',
      askInCoachLang: 'Frag mich einfach auf Deutsch, danach wechseln wir direkt zurück.',
      askInCoachLangLobby: 'Frag mich etwas auf Deutsch oder drücke 1 bis 9 für einen Tutor.',
      lobbyReturn: 'Zurück im Menü. 1 bis 3 für Japanisch, 4 bis 6 für Spanisch, 7 bis 9 für Mandarin.',
      callbackClosing: (delaySeconds) =>
        `Das ist eine feine Grammatikfrage, ich prüfe das lieber genau statt zu raten. Ich rufe dich in etwa ${delaySeconds} Sekunden zurück!`,
      repeatHint: 'Sag zuerst einen Satz und drücke Raute, um ihn langsamer zu hören.',
      turnSnag: 'Entschuldigung, ein kurzer Aussetzer. Kannst du das wiederholen?',
    },
  },
  'hi-IN': {
    code: 'hi-IN',
    name: 'Hindi',
    nativeName: 'हिन्दी',
    edgeMaleVoice: 'hi-IN-MadhurNeural',
    edgeFemaleVoice: 'hi-IN-SwaraNeural',
    googleVoice: 'hi-IN-Neural2-B',
    amazonVoice: 'Kajal-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `मैं ${personaName} हूँ। मेरे साथ ${tName('hi-IN', targetLangName)} का अभ्यास करें, और मैं आपको हिन्दी में समझाऊँगा।`,
    uiPhrases: {
      silenceNudgeLobby: 'आराम से बोलें। ट्यूटर चुनने के लिए 1 से 9 दबाएँ, या अपनी भाषा बताएँ।',
      silenceNudgePersona: 'जब तैयार हों एक वाक्य बोलें, या हिन्दी में पूछने के लिए 0 दबाएँ।',
      askInCoachLang: 'हिन्दी में अपना सवाल पूछें, फिर हम तुरंत अभ्यास पर लौटेंगे।',
      askInCoachLangLobby: 'हिन्दी में कुछ भी पूछें, या 1 से 9 दबाकर ट्यूटर चुनें।',
      lobbyReturn: 'वापस लॉबी में। जापानी के लिए 1 से 3, स्पेनिश के लिए 4 से 6, मंदारिन के लिए 7 से 9।',
      callbackClosing: (delaySeconds) =>
        `यह व्याकरण का एक बारीक नियम है, मैं अंदाज़ा लगाने के बजाय इसकी पुष्टि करके लगभग ${delaySeconds} सेकंड में वापस कॉल करूँगा!`,
      repeatHint: 'पहले एक वाक्य बोलें, फिर धीरे सुनने के लिए हैश दबाएँ।',
      turnSnag: 'माफ़ कीजिए, थोड़ी दिक्कत आ गई। क्या आप फिर से बोल सकते हैं?',
    },
  },
  'ar-SA': {
    code: 'ar-SA',
    name: 'Arabic',
    nativeName: 'العربية',
    edgeMaleVoice: 'ar-SA-HamedNeural',
    edgeFemaleVoice: 'ar-SA-ZariyahNeural',
    googleVoice: 'ar-XA-Wavenet-B',
    amazonVoice: 'Hala-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `أنا ${personaName}. تدرّب معي على ${tName('ar-SA', targetLangName)} وسأصحّح لك فوراً باللغة العربية.`,
    uiPhrases: {
      silenceNudgeLobby: 'خذ وقتك. اضغط من 1 إلى 9 لاختيار معلم، أو قل اللغة التي تريدها.',
      silenceNudgePersona: 'خذ وقتك، قل جملة عندما تكون جاهزاً، أو اضغط 0 للسؤال بالعربية.',
      askInCoachLang: 'تفضّل، اسألني بالعربية وسنعود مباشرة للتدريب بعدها.',
      askInCoachLangLobby: 'اسألني أي شيء بالعربية، أو اضغط من 1 إلى 9 لاختيار معلم.',
      lobbyReturn: 'عدنا إلى القائمة. من 1 إلى 3 لليابانية، 4 إلى 6 للإسبانية، 7 إلى 9 للصينية.',
      callbackClosing: (delaySeconds) =>
        `هذه قاعدة نحوية دقيقة وأفضّل التأكد منها بدلاً من التخمين. سأعاود الاتصال بك خلال حوالي ${delaySeconds} ثانية!`,
      repeatHint: 'قل جملة أولاً، ثم اضغط مربع لسماعها ببطء.',
      turnSnag: 'عذراً، حدث خطأ سريع. هل يمكنك الإعادة؟',
    },
  },
  'zh-CN': {
    code: 'zh-CN',
    name: 'Mandarin Chinese',
    nativeName: '中文',
    edgeMaleVoice: 'zh-CN-YunxiNeural',
    edgeFemaleVoice: 'zh-CN-XiaoxiaoNeural',
    googleVoice: 'cmn-CN-Wavenet-B',
    amazonVoice: 'Zhiyu-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `我是${personaName}。和我练习${tName('zh-CN', targetLangName)}吧，有错误我会马上用中文给你讲解。`,
    uiPhrases: {
      silenceNudgeLobby: '别着急，按1到9选择老师，或者直接告诉我你想练哪种语言。',
      silenceNudgePersona: '慢慢来，准备好就说一句话，或者按0用中文提问。',
      askInCoachLang: '请用中文提问，回答完我们马上继续练习。',
      askInCoachLangLobby: '请用中文问我，或者按1到9选择老师。',
      lobbyReturn: '已回到大厅。1到3是日语，4到6是西班牙语，7到9是中文。',
      callbackClosing: (delaySeconds) =>
        `这是一个很细微的语法区别，我想先核实准确再告诉你。大约${delaySeconds}秒后我会给你回电！`,
      repeatHint: '先说一句话，按井号键随时可以听慢速重复。',
      turnSnag: '抱歉，刚才卡了一下，能再说一遍吗？',
    },
  },
  'ja-JP': {
    code: 'ja-JP',
    name: 'Japanese',
    nativeName: '日本語',
    edgeMaleVoice: 'ja-JP-KeitaNeural',
    edgeFemaleVoice: 'ja-JP-NanamiNeural',
    googleVoice: 'ja-JP-Neural2-D',
    amazonVoice: 'Takumi-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `${personaName}です。一緒に${tName('ja-JP', targetLangName)}を練習しましょう。間違いは日本語で分かりやすく直します。`,
    uiPhrases: {
      silenceNudgeLobby: 'ゆっくりで大丈夫ですよ。1から9を押して講師を選ぶか、話したい言語を言ってください。',
      silenceNudgePersona: '準備ができたら話してください。日本語で質問したい時は0を押してください。',
      askInCoachLang: 'どうぞ、日本語で質問してください。その後すぐ練習に戻ります。',
      askInCoachLangLobby: '何でも日本語で聞いてください。または1から9で講師を選んでください。',
      lobbyReturn: 'ロビーに戻りました。1から3は日本語、4から6はスペイン語、7から9は中国語です。',
      callbackClosing: (delaySeconds) =>
        `それはとても細かい文法の違いなので、しっかり確認してからお答えします。約${delaySeconds}秒後に折り返しお電話しますね！`,
      repeatHint: 'まず何か話してみてください。シャープを押すといつでもゆっくり聞き直せます。',
      turnSnag: 'すみません、少し調子が悪かったです。もう一度言ってもらえますか？',
    },
  },
  'ko-KR': {
    code: 'ko-KR',
    name: 'Korean',
    nativeName: '한국어',
    edgeMaleVoice: 'ko-KR-InJoonNeural',
    edgeFemaleVoice: 'ko-KR-SunHiNeural',
    googleVoice: 'ko-KR-Neural2-C',
    amazonVoice: 'Seoyeon-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `저는 ${personaName}입니다. 저와 ${tName('ko-KR', targetLangName)}를 연습하시면 한국어로 바로 교정해 드릴게요.`,
    uiPhrases: {
      silenceNudgeLobby: '천천히 하세요. 1번부터 9번으로 튜터를 선택하거나 원하는 언어를 말씀해 주세요.',
      silenceNudgePersona: '준비되시면 문장을 말씀해 주세요. 한국어로 질문하려면 0번을 누르세요.',
      askInCoachLang: '한국어로 편하게 질문하세요. 답한 뒤에 바로 연습으로 돌아갈게요.',
      askInCoachLangLobby: '한국어로 무엇이든 물어보시거나 1~9번으로 튜터를 선택하세요.',
      lobbyReturn: '로비로 돌아왔습니다. 일본어는 1~3번, 스페인어는 4~6번, 중국어는 7~9번입니다.',
      callbackClosing: (delaySeconds) =>
        `이건 미묘한 문법 차이라 추측하지 않고 정확히 확인해 드릴게요. 약 ${delaySeconds}초 후에 다시 전화드릴게요!`,
      repeatHint: '먼저 문장을 말해 보세요. 우물 정자를 누르면 천천히 다시 들려드려요.',
      turnSnag: '죄송해요, 잠깐 문제가 생겼어요. 다시 한 번 말씀해 주실래요?',
    },
  },
  'it-IT': {
    code: 'it-IT',
    name: 'Italian',
    nativeName: 'Italiano',
    edgeMaleVoice: 'it-IT-DiegoNeural',
    edgeFemaleVoice: 'it-IT-IsabellaNeural',
    googleVoice: 'it-IT-Neural2-C',
    amazonVoice: 'Adriano-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Sono ${personaName}. Pratica il tuo ${tName('it-IT', targetLangName)} con me e ti correggerò subito in italiano.`,
    uiPhrases: {
      silenceNudgeLobby: 'Fai con calma. Premi da 1 a 9 per scegliere un tutor, oppure dimmi quale lingua vuoi.',
      silenceNudgePersona: 'Fai con calma, dì una frase quando sei pronto, oppure premi 0 per chiedere in italiano.',
      askInCoachLang: 'Pure, chiedimi in italiano e poi torniamo subito a fare pratica.',
      askInCoachLangLobby: 'Chiedimi tutto quello che vuoi in italiano, oppure premi da 1 a 9.',
      lobbyReturn: 'Di nuovo alla reception. Da 1 a 3 per il giapponese, 4 a 6 per lo spagnolo, 7 a 9 per il cinese.',
      callbackClosing: (delaySeconds) =>
        `È una sfumatura grammaticale delicata e preferisco verificare invece di indovinare. Ti richiamo tra circa ${delaySeconds} secondi!`,
      repeatHint: 'Di prima una frase e poi premi cancelletto per ascoltarla più lentamente.',
      turnSnag: 'Scusa, piccolo intoppo. Puoi ripetere?',
    },
  },
  'tr-TR': {
    code: 'tr-TR',
    name: 'Turkish',
    nativeName: 'Türkçe',
    edgeMaleVoice: 'tr-TR-AhmetNeural',
    edgeFemaleVoice: 'tr-TR-EmelNeural',
    googleVoice: 'tr-TR-Wavenet-B',
    amazonVoice: 'Burcu-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Ben ${personaName}. Benimle ${tName('tr-TR', targetLangName)} pratik yap, hatalarını hemen Türkçe açıklayayım.`,
    uiPhrases: {
      silenceNudgeLobby: 'Acele etme. Eğitmen seçmek için 1 ile 9 arasında bir tuşa bas ya da istediğin dili söyle.',
      silenceNudgePersona: 'Hazır olduğunda bir cümle kur, ya da Türkçe sormak için 0’a bas.',
      askInCoachLang: 'Sorunu Türkçe sorabilirsin, sonra hemen pratiğe döneriz.',
      askInCoachLangLobby: 'Bana Türkçe istediğini sorabilir ya da 1-9 arası bir eğitmen seçebilirsin.',
      lobbyReturn: 'Lobiye döndük. Japonca için 1-3, İspanyolca için 4-6, Çince için 7-9.',
      callbackClosing: (delaySeconds) =>
        `Bu ince bir dilbilgisi konusu, tahmin etmek yerine doğrulamak istiyorum. Yaklaşık ${delaySeconds} saniye içinde seni geri arayacağım!`,
      repeatHint: 'Önce bir cümle söyle, daha yavaş duymak için kare tuşuna bas.',
      turnSnag: 'Kusura bakma, kısa bir aksaklık oldu. Tekrar eder misin?',
    },
  },
  'sw-KE': {
    code: 'sw-KE',
    name: 'Swahili',
    nativeName: 'Kiswahili',
    edgeMaleVoice: 'sw-KE-RafikiNeural',
    edgeFemaleVoice: 'sw-KE-ZuriNeural',
    googleVoice: 'en-KE-Standard-B',
    amazonVoice: 'Matthew-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Mimi ni ${personaName}. Fanya mazoezi ya ${tName('sw-KE', targetLangName)} nami, nami nitakusahihisha kwa Kiswahili.`,
    uiPhrases: {
      silenceNudgeLobby: 'Usiwe na haraka. Bonyeza 1 hadi 9 kuchagua mwalimu, au sema lugha unayotaka.',
      silenceNudgePersona: 'Ukishajiandaa sema sentensi, au bonyeza 0 kuuliza kwa Kiswahili.',
      askInCoachLang: 'Endelea, niulize kwa Kiswahili kisha tutarudi kwenye mazoezi.',
      askInCoachLangLobby: 'Niulize chochote kwa Kiswahili, au bonyeza 1 hadi 9 kuchagua mwalimu.',
      lobbyReturn: 'Tumerudi kwenye mapokezi. 1 hadi 3 Kijapani, 4 hadi 6 Kihispania, 7 hadi 9 Kichina.',
      callbackClosing: (delaySeconds) =>
        `Hili ni suala la sarufi linalohitaji uhakika, sitaki kubahatisha. Nitakupigia tena baada ya sekunde ${delaySeconds} hivi!`,
      repeatHint: 'Sema sentensi kwanza, kisha bonyeza alama ya reli ili isikike polepole.',
      turnSnag: 'Samahani, kulitokea tatizo dogo. Tafadhali rudia?',
    },
  },
  'id-ID': {
    code: 'id-ID',
    name: 'Indonesian',
    nativeName: 'Bahasa Indonesia',
    edgeMaleVoice: 'id-ID-ArdiNeural',
    edgeFemaleVoice: 'id-ID-GadisNeural',
    googleVoice: 'id-ID-Wavenet-B',
    amazonVoice: 'Matthew-Neural',
    buildEntranceCoachingLine: (personaName, targetLangName) =>
      `Saya ${personaName}. Latih ${tName('id-ID', targetLangName)} kamu bersama saya, dan saya akan mengoreksinya dalam Bahasa Indonesia.`,
    uiPhrases: {
      silenceNudgeLobby: 'Santai saja. Tekan 1 sampai 9 untuk memilih tutor, atau sebutkan bahasa yang kamu mau.',
      silenceNudgePersona: 'Ucapkan satu kalimat kapan saja kamu siap, atau tekan 0 untuk bertanya dalam Bahasa Indonesia.',
      askInCoachLang: 'Silakan tanya dalam Bahasa Indonesia, setelah itu kita langsung lanjut latihan.',
      askInCoachLangLobby: 'Tanyakan apa saja dalam Bahasa Indonesia, atau tekan 1 sampai 9 untuk memilih tutor.',
      lobbyReturn: 'Kembali ke lobi. 1 sampai 3 untuk Jepang, 4 sampai 6 untuk Spanyol, 7 sampai 9 untuk Mandarin.',
      callbackClosing: (delaySeconds) =>
        `Ini nuansa tata bahasa yang cukup halus, jadi saya ingin memastikan dulu daripada menebak. Saya akan telepon balik sekitar ${delaySeconds} detik lagi!`,
      repeatHint: 'Ucapkan kalimat dulu, lalu tekan pagar kapan saja untuk mendengar versi pelannya.',
      turnSnag: 'Maaf, sempat ada gangguan kecil. Bisa ulangi sekali lagi?',
    },
  },
};

export const COACHING_LANGUAGE_LIST: CoachingLanguageDefinition[] = Object.values(COACHING_LANGUAGES);

export function isValidCoachingLanguage(code?: string): code is CoachingLanguageCode {
  if (!code) return false;
  return code in COACHING_LANGUAGES;
}

export function resolveCoachingLanguage(code?: string): CoachingLanguageDefinition {
  if (!code) return COACHING_LANGUAGES[DEFAULT_COACHING_LANGUAGE];
  const trimmed = code.trim();
  if (isValidCoachingLanguage(trimmed)) {
    return COACHING_LANGUAGES[trimmed];
  }
  const lower = trimmed.toLowerCase();
  const exactCi = COACHING_LANGUAGE_LIST.find((l) => l.code.toLowerCase() === lower);
  if (exactCi) return exactCi;
  const prefix = lower.split(/[-_]/)[0];
  const byPrefix = COACHING_LANGUAGE_LIST.find((l) => l.code.toLowerCase().split('-')[0] === prefix);
  return byPrefix ?? COACHING_LANGUAGES[DEFAULT_COACHING_LANGUAGE];
}
