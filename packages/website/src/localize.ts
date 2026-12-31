// Build-time static localization for www.goaal.app: translates each rendered English page into all 13 non-English
// locales using public/brand/lang/<code>.json, rewrites canonical/OG/hreflang/internal links, and builds sitemap.xml.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP, SITE, SITE_LOCALES } from './pages.ts';

const PAGE_PATHS = ['/', '/templates/', '/agents/', '/install/', '/privacy/', '/terms/'] as const;
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TAGS = new Set(['script', 'style']);
const FIXED_TAGS = new Set(['script', 'style', 'svg', 'code']);
const TRANSLATED_ATTRS = ['aria-label', 'title'] as const;
const WORD = /\p{L}{2}/u;

// Localized meta descriptions (not stored in client-side lang/*.json to keep runtime bundles lean).
const META_DESCRIPTIONS: Record<string, Record<string, string>> = {
  es: {
    '/': 'Convierte grandes metas en mapas visuales de tareas para ti, tu equipo y agentes de IA como Claude, ChatGPT, Gemini y Codex. Gratis y open source.',
    '/templates/': 'Abre plantillas gratuitas de mapas de objetivos en un clic para familias, proyectos escolares, fitness, equipos y agentes de IA. Sin cuenta.',
    '/agents/': 'Conecta Claude Code, ChatGPT, Gemini, Grok Build y Codex a un tablero MCP compartido. Aplica reglas, coordina en chats y transfiere tareas.',
    '/install/': 'Instala Goaal en local con su CLI en Rust y servidor MCP en macOS, Windows o Linux. Guarda tus metas en ~/.goaal/ y conecta tus agentes de IA.',
    '/privacy/': 'Cómo protege Goaal tus objetivos en local y online: cifrado de extremo a extremo, cero rastreadores, 30 días en modo invitado y borrado en un clic.',
    '/terms/': 'Términos de servicio claros de Goaal: licencia open source MIT, propiedad total de tus metas y archivos, caducidad del modo invitado y uso aceptable.',
  },
  'zh-CN': {
    '/': '把大目标拆成可视化的任务地图，供你、团队与 Claude、ChatGPT、Gemini、Codex 等 AI 智能体协同完成。免费开源，支持本地或在线使用。',
    '/templates/': '一键打开免费目标地图模板，适用于家庭计划、学校项目、90 天健身、副业项目、团队冲刺和 AI 编程智能体，无需注册。',
    '/agents/': '将 Claude Code、ChatGPT、Gemini、Grok Build 和 Codex 连接到同一个 MCP 目标看板。执行任务规则，在任务对话中协作交接。',
    '/install/': '在 macOS、Windows 或 Linux 上本地安装 Goaal、Rust CLI 与 MCP 服务器。目标保存在 ~/.goaal/，几秒即可连接 AI 智能体。',
    '/privacy/': '了解 Goaal 如何在本地和在线保护你的数据：端到端加密分享、零广告追踪、在线访客 30 天保留及一键彻底删除。',
    '/terms/': 'Goaal 服务条款：MIT 开源协议、你对目标与文件的完整所有权、在线访客模式过期规则及合理使用说明。',
  },
  de: {
    '/': 'Verwandle große Ziele in visuelle Aufgabenkarten für dich, dein Team und KI-Agenten wie Claude, ChatGPT, Gemini und Codex. Kostenlos und Open Source.',
    '/templates/': 'Öffne kostenlose Zielkarten-Vorlagen mit einem Klick für Familie, Schule, Fitness, Teams und KI-Coding-Agenten. Ohne Konto sofort starten.',
    '/agents/': 'Verbinde Claude Code, ChatGPT, Gemini, Grok Build und Codex mit einem gemeinsamen MCP-Zielboard. Mit klaren Regeln, Chats und Übergaben.',
    '/install/': 'Installiere Goaal lokal mit Rust-CLI und MCP-Server auf macOS, Windows oder Linux. Speichere Ziele in ~/.goaal/ und verbinde KI-Agenten.',
    '/privacy/': 'Wie Goaal deine Ziele lokal und online schützt: Ende-zu-Ende-verschlüsseltes Teilen, kein Tracking, 30 Tage Gastmodus und Löschen mit einem Klick.',
    '/terms/': 'Klare Nutzungsbedingungen für Goaal: MIT-Open-Source-Lizenz, volles Eigentum an deinen Daten, Ablauf im Gastmodus und zulässige Nutzung.',
  },
  fr: {
    '/': 'Transformez vos grands objectifs en cartes de tâches visuelles pour vous, votre équipe et vos agents IA (Claude, ChatGPT, Gemini, Codex). Gratuit et open source.',
    '/templates/': 'Ouvrez en un clic des modèles gratuits de cartes d’objectifs pour la famille, l’école, le sport, les équipes et les agents IA. Sans compte.',
    '/agents/': 'Connectez Claude Code, ChatGPT, Gemini, Grok Build et Codex à un tableau MCP partagé. Règles de tâche, chats dédiés et relais fluides.',
    '/install/': 'Installez Goaal localement avec sa CLI Rust et son serveur MCP sur macOS, Windows ou Linux. Gardez vos objectifs dans ~/.goaal/.',
    '/privacy/': 'Comment Goaal protège vos données en local et en ligne : partage chiffré de bout en bout, zéro traceur publicitaire et suppression en un clic.',
    '/terms/': 'Conditions d’utilisation de Goaal : licence open source MIT, propriété totale de vos objectifs et fichiers, expiration du mode invité.',
  },
  'pt-BR': {
    '/': 'Transforme grandes metas em mapas visuais de tarefas para você, sua equipe e agentes de IA como Claude, ChatGPT, Gemini e Codex. Grátis e open source.',
    '/templates/': 'Abra modelos gratuitos de mapas de metas em um clique para família, escola, treino, projetos, times e agentes de IA. Sem precisar de conta.',
    '/agents/': 'Conecte Claude Code, ChatGPT, Gemini, Grok Build e Codex a um quadro MCP compartilhado. Aplique regras, coordene em chats e passe tarefas.',
    '/install/': 'Instale o Goaal localmente com CLI em Rust e servidor MCP no macOS, Windows ou Linux. Salve metas em ~/.goaal/ e conecte seus agentes de IA.',
    '/privacy/': 'Como o Goaal protege suas metas localmente e online: compartilhamento criptografado de ponta a ponta, zero rastreadores e exclusão em um clique.',
    '/terms/': 'Termos de Serviço do Goaal: licença open source MIT, propriedade total das suas metas e arquivos, expiração do modo convidado e uso aceitável.',
  },
  ja: {
    '/': '大きな目標を視覚的なタスクマップへ。あなた、チーム、Claude・ChatGPT・Gemini・CodexなどのAIエージェントが共有できる無料オープンソースボード。',
    '/templates/': '家族、学校の課題、90日フィットネス、個人開発、チーム、AIエージェント向けの無料目標マップテンプレートをワンクリックで開始。登録不要。',
    '/agents/': 'Claude Code、ChatGPT、Gemini、Grok Build、Codexを1つの共有MCPタスクボードに接続。ルール確認、タスクチャット、安全な引き継ぎを実現。',
    '/install/': 'macOS、Windows、LinuxにGoaalのローカルアプリ、Rust CLI、MCPサーバーをインストール。~/.goaal/に保存し数秒でAIエージェントを接続。',
    '/privacy/': 'Goaalのローカル・オンラインデータ保護：エンドツーエンド暗号化共有、広告トラッカーゼロ、30日ゲスト保持、ワンクリック削除。',
    '/terms/': 'Goaal利用規約：MITオープンソースライセンス、目標とファイルの完全な所有権、オンラインゲストモードの有効期限、適正利用について。',
  },
  ko: {
    '/': '큰 목표를 시각적 작업 맵으로 나누어 팀과 Claude, ChatGPT, Gemini, Codex 같은 AI 에이전트와 함께 완료하세요. 무료 오픈소스, 로컬 및 온라인 지원.',
    '/templates/': '가족, 학교 과제, 90일 피트니스, 사이드 프로젝트, 팀 스프린트, AI 코딩 에이전트용 무료 목표 맵 템플릿을 가입 없이 원클릭으로 여세요.',
    '/agents/': 'Claude Code, ChatGPT, Gemini, Grok Build, Codex를 하나의 공유 MCP 작업 보드에 연결하세요. 규칙 검증, 작업 채팅, 깔끔한 인계를 지원합니다.',
    '/install/': 'macOS, Windows, Linux에 Goaal 로컬 앱, Rust CLI, MCP 서버를 설치하세요. ~/.goaal/에 저장하고 몇 초 만에 AI 에이전트를 연결할 수 있습니다.',
    '/privacy/': 'Goaal의 로컬 및 온라인 데이터 보호 정책: 종단간 암호화 공유, 광고 추적 없음, 30일 게스트 보관, 원클릭 삭제.',
    '/terms/': 'Goaal 서비스 이용약관: MIT 오픈소스 라이선스, 목표 및 파일에 대한 완전한 소유권, 온라인 게스트 모드 만료 및 이용 정책.',
  },
  hi: {
    '/': 'बड़े लक्ष्यों को विजुअल कार्य मानचित्र में बदलें। अपने, अपनी टीम और Claude, ChatGPT, Gemini, Codex जैसे AI एजेंटों के लिए मुफ़्त और ओपन-सोर्स बोर्ड।',
    '/templates/': 'परिवार, स्कूल प्रोजेक्ट, फिटनेस, साइड प्रोजेक्ट, टीम और AI कोडिंग एजेंटों के लिए मुफ़्त 1-क्लिक लक्ष्य टेम्पलेट खोलें। किसी खाते की ज़रूरत नहीं।',
    '/agents/': 'Claude Code, ChatGPT, Gemini, Grok Build और Codex को एक साझा MCP लक्ष्य बोर्ड से जोड़ें। नियम लागू करें और टास्क चैट में समन्वय करें।',
    '/install/': 'macOS, Windows या Linux पर Goaal लोकल ऐप, Rust CLI और MCP सर्वर इंस्टॉल करें। लक्ष्य ~/.goaal/ में रखें और तुरंत AI एजेंट जोड़ें।',
    '/privacy/': 'Goaal आपके लक्ष्यों की सुरक्षा कैसे करता है: एंड-टू-एंड एन्क्रिप्टेड शेयरिंग, शून्य विज्ञापन ट्रैकर, 30-दिन गेस्ट मोड और एक-क्लिक डिलीट।',
    '/terms/': 'Goaal की सेवा की शर्तें: MIT ओपन-सोर्स लाइसेंस, आपके लक्ष्यों और फ़ाइलों पर पूर्ण स्वामित्व, और ऑनलाइन गेस्ट मोड समाप्ति नियम।',
  },
  ar: {
    '/': 'حوّل الأهداف الكبيرة إلى خرائط مهام مرئية لك ولفريقك ووكلاء الذكاء الاصطناعي مثل Claude وChatGPT وGemini وCodex. مجاني ومفتوح المصدر.',
    '/templates/': 'افتح قوالب خرائط أهداف مجانية بنقرة واحدة للعائلة والدراسة واللياقة والفرق ووكلاء البرمجة بالذكاء الاصطناعي دون إنشاء حساب.',
    '/agents/': 'اربط Claude Code وChatGPT وGemini وGrok Build وCodex بلوحة MCP مشتركة. طبّق القواعد ونسّق في محادثات المهام وسلّم العمل بسلاسة.',
    '/install/': 'ثبّت Goaal محلياً مع واجهة أوامر Rust وخادم MCP على macOS أو Windows أو Linux. احفظ أهدافك في ~/.goaal/ واربط وكلاءك في ثوانٍ.',
    '/privacy/': 'كيف يحمي Goaal بياناتك محلياً وعبر الإنترنت: مشاركة مشفرة من طرف إلى طرف، دون متتبعات إعلانية، وحذف فوري بنقرة واحدة.',
    '/terms/': 'شروط خدمة Goaal: رخصة MIT مفتوحة المصدر، ملكية كاملة لأهدافك وملفاتك، وانتهاء صلاحية وضع الضيف بعد 30 يوماً.',
  },
  id: {
    '/': 'Ubah tujuan besar menjadi peta tugas visual untukmu, timmu, dan agen AI seperti Claude, ChatGPT, Gemini, dan Codex. Gratis dan open source.',
    '/templates/': 'Buka templat peta tujuan gratis dalam satu klik untuk keluarga, tugas sekolah, kebugaran, tim, dan agen AI. Tanpa perlu akun.',
    '/agents/': 'Hubungkan Claude Code, ChatGPT, Gemini, Grok Build, dan Codex ke satu papan tugas MCP bersama. Terapkan aturan, chat tugas, dan serah terima.',
    '/install/': 'Pasang Goaal secara lokal dengan Rust CLI dan server MCP di macOS, Windows, atau Linux. Simpan tujuan di ~/.goaal/ dan hubungkan agen AI.',
    '/privacy/': 'Cara Goaal melindungi datamu secara lokal dan online: berbagi terenkripsi end-to-end, tanpa pelacak iklan, dan hapus sekali klik.',
    '/terms/': 'Ketentuan Layanan Goaal: lisensi open source MIT, kepemilikan penuh atas tujuan dan file, masa berlaku mode tamu, dan penggunaan wajar.',
  },
  ru: {
    '/': 'Превращайте большие цели в наглядные карты задач для себя, команды и ИИ-агентов (Claude, ChatGPT, Gemini, Codex). Бесплатно и с открытым кодом.',
    '/templates/': 'Открывайте бесплатные шаблоны карт целей в один клик для семьи, учёбы, фитнеса, командных спринтов и ИИ-агентов. Без регистрации.',
    '/agents/': 'Подключите Claude Code, ChatGPT, Gemini, Grok Build и Codex к общей MCP-доске задач. Единые правила, чаты по задачам и передача работы.',
    '/install/': 'Установите Goaal локально с Rust CLI и MCP-сервером на macOS, Windows или Linux. Храните цели в ~/.goaal/ и подключайте ИИ-агентов.',
    '/privacy/': 'Как Goaal защищает ваши данные локально и онлайн: сквозное шифрование при обмене, без рекламных трекеров и удаление в один клик.',
    '/terms/': 'Условия использования Goaal: открытая лицензия MIT, полное владение вашими целями и файлами, срок хранения гостевого режима.',
  },
  it: {
    '/': 'Trasforma grandi obiettivi in mappe visive di attività per te, il tuo team e agenti IA come Claude, ChatGPT, Gemini e Codex. Gratuito e open source.',
    '/templates/': 'Apri modelli gratuiti di mappe obiettivi in un clic per famiglia, scuola, fitness, progetti, team e agenti IA. Senza account.',
    '/agents/': 'Collega Claude Code, ChatGPT, Gemini, Grok Build e Codex a una bacheca MCP condivisa. Regole chiare, chat per attività e passaggi puliti.',
    '/install/': 'Installa Goaal in locale con CLI Rust e server MCP su macOS, Windows o Linux. Salva gli obiettivi in ~/.goaal/ e collega i tuoi agenti IA.',
    '/privacy/': 'Come Goaal protegge i tuoi dati in locale e online: condivisione crittografata end-to-end, zero tracker pubblicitari ed eliminazione in un clic.',
    '/terms/': 'Termini di servizio di Goaal: licenza open source MIT, piena proprietà dei tuoi obiettivi e file, scadenza della modalità ospite e uso corretto.',
  },
  tr: {
    '/': 'Büyük hedefleri kendin, ekibin ve Claude, ChatGPT, Gemini, Codex gibi yapay zeka ajanları için görsel görev haritalarına dönüştür. Ücretsiz ve açık kaynak.',
    '/templates/': 'Aile, okul, fitness, yan projeler, ekip sprintleri ve yapay zeka ajanları için ücretsiz tek tıkla hedef haritası şablonlarını hesapsız aç.',
    '/agents/': 'Claude Code, ChatGPT, Gemini, Grok Build ve Codex ajanlarını tek bir ortak MCP görev panosuna bağla. Kurallar, görev sohbetleri ve temiz devirler.',
    '/install/': 'macOS, Windows veya Linux üzerinde Rust CLI ve MCP sunucusuyla Goaal kur. Hedeflerini ~/.goaal/ içinde sakla ve ajanlarını saniyeler içinde bağla.',
    '/privacy/': 'Goaal verilerini yerelde ve çevrimiçinde nasıl korur: uçtan uca şifreli paylaşım, sıfır reklam izleyicisi ve tek tıkla silme.',
    '/terms/': 'Goaal Hizmet Şartları: MIT açık kaynak lisansı, hedef ve dosyalarının tam mülkiyeti, misafir modu süresi ve kabul edilebilir kullanım.',
  },
};

interface TextNode { type: 'text'; value: string }
interface RawNode { type: 'raw'; value: string }
interface ElemNode { type: 'element'; tag: string; attrs: Array<[string, string | null]>; selfClosing: boolean; children: HtmlNode[] }
type HtmlNode = TextNode | RawNode | ElemNode;

const decodeEntities = (s: string) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&middot;/g, '·').replace(/&rarr;/g, '→').replace(/&larr;/g, '←').replace(/&darr;/g, '↓')
    .replace(/&copy;/g, '©').replace(/&times;/g, '×');

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function parseAttrs(raw: string): Array<[string, string | null]> {
  const attrs: Array<[string, string | null]> = [];
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const val = m[2] ?? m[3] ?? m[4] ?? null;
    attrs.push([m[1], val === null ? null : decodeEntities(val)]);
  }
  return attrs;
}

function parseHtml(html: string): HtmlNode[] {
  const root: ElemNode = { type: 'element', tag: '#root', attrs: [], selfClosing: false, children: [] };
  const stack: ElemNode[] = [root];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      stack[stack.length - 1].children.push({ type: 'text', value: decodeEntities(html.slice(i)) });
      break;
    }
    if (lt > i) {
      stack[stack.length - 1].children.push({ type: 'text', value: decodeEntities(html.slice(i, lt)) });
    }
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      const stop = end === -1 ? html.length : end + 3;
      stack[stack.length - 1].children.push({ type: 'raw', value: html.slice(lt, stop) });
      i = stop;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt + 2);
      const stop = end === -1 ? html.length : end + 1;
      stack[stack.length - 1].children.push({ type: 'raw', value: html.slice(lt, stop) });
      i = stop;
      continue;
    }
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt + 2);
      const tag = html.slice(lt + 2, end).trim().toLowerCase();
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) { stack.length = k; break; }
      }
      i = end + 1;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    const inside = html.slice(lt + 1, gt);
    const selfClosing = inside.endsWith('/');
    const body = selfClosing ? inside.slice(0, -1) : inside;
    const spaceIdx = body.search(/\s/);
    const tag = (spaceIdx === -1 ? body : body.slice(0, spaceIdx)).toLowerCase();
    const attrStr = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
    const node: ElemNode = { type: 'element', tag, attrs: parseAttrs(attrStr), selfClosing: selfClosing || VOID_TAGS.has(tag), children: [] };
    stack[stack.length - 1].children.push(node);
    i = gt + 1;
    if (RAW_TAGS.has(tag) && !node.selfClosing) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(i);
      const match = closeRe.exec(rest);
      if (match) {
        node.children.push({ type: 'raw', value: rest.slice(0, match.index) });
        i += match.index + match[0].length;
      }
    } else if (!node.selfClosing) {
      stack.push(node);
    }
  }
  return root.children;
}

function serializeHtml(nodes: HtmlNode[]): string {
  let out = '';
  for (const n of nodes) {
    if (n.type === 'raw') { out += n.value; continue; }
    if (n.type === 'text') { out += escapeText(n.value); continue; }
    const attrStr = n.attrs.map(([k, v]) => (v === null ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`)).join('');
    if (VOID_TAGS.has(n.tag)) {
      out += `<${n.tag}${attrStr}>`;
    } else if (n.selfClosing && n.children.length === 0) {
      out += `<${n.tag}${attrStr}/>`;
    } else {
      out += `<${n.tag}${attrStr}>${serializeHtml(n.children)}</${n.tag}>`;
    }
  }
  return out;
}

const getAttr = (el: ElemNode, name: string): string | null => el.attrs.find(([k]) => k === name)?.[1] ?? null;
const setAttr = (el: ElemNode, name: string, value: string): void => {
  const found = el.attrs.find(([k]) => k === name);
  if (found) found[1] = value;
  else el.attrs.push([name, value]);
};

const isFixed = (el: ElemNode): boolean => FIXED_TAGS.has(el.tag) || getAttr(el, 'translate') === 'no';
const hasText = (el: ElemNode): boolean => el.children.some((c) => c.type === 'text' && c.value.trim().length > 0);

function extractSource(el: ElemNode, parts: ElemNode[]): string {
  let text = '';
  for (const child of el.children) {
    if (child.type === 'text') text += child.value.replace(/\s+/g, ' ');
    if (child.type !== 'element') continue;
    const index = parts.push(child) - 1;
    const inner = isFixed(child) ? '' : extractSource(child, parts);
    text += WORD.test(inner) || /<\d/.test(inner) ? `<${index}>${inner}</${index}>` : `<${index}/>`;
  }
  return text;
}

function fillTranslated(el: ElemNode, translated: string, parts: ElemNode[]): void {
  const rootChildren: HtmlNode[] = [];
  const open: Array<{ children: HtmlNode[]; target?: ElemNode }> = [{ children: rootChildren }];
  for (const piece of translated.split(/(<\/?\d+\/?>)/)) {
    const tag = piece.match(/^<(\/?)(\d+)(\/?)>$/);
    if (!tag) {
      if (piece) open[open.length - 1].children.push({ type: 'text', value: piece });
    } else if (tag[1]) {
      const top = open.pop()!;
      if (top.target) top.target.children = top.children;
    } else {
      const target = parts[Number(tag[2])];
      open[open.length - 1].children.push(target);
      if (!tag[3]) open.push({ children: [], target });
    }
  }
  el.children = rootChildren;
}

function translateAttrsDeep(el: ElemNode, catalog: Record<string, string>, insideFixed = false): void {
  const fixed = insideFixed || isFixed(el);
  if (!fixed) {
    for (const name of TRANSLATED_ATTRS) {
      const key = getAttr(el, name);
      if (key && WORD.test(key) && catalog[key]) setAttr(el, name, catalog[key]);
    }
  }
  for (const child of el.children) {
    if (child.type === 'element') translateAttrsDeep(child, catalog, fixed);
  }
}

function translateBody(el: ElemNode, catalog: Record<string, string>): void {
  if (isFixed(el)) return;
  for (const name of TRANSLATED_ATTRS) {
    const key = getAttr(el, name);
    if (key && WORD.test(key) && catalog[key]) setAttr(el, name, catalog[key]);
  }
  if (hasText(el)) {
    const parts: ElemNode[] = [];
    const key = extractSource(el, parts).trim();
    if (WORD.test(key)) {
      if (catalog[key]) fillTranslated(el, catalog[key], parts);
      for (const child of el.children) {
        if (child.type === 'element') translateAttrsDeep(child, catalog, false);
      }
      return;
    }
  }
  for (const child of el.children) {
    if (child.type === 'element') translateBody(child, catalog);
  }
}

function rewriteInternalLinks(el: ElemNode, code: string): void {
  if (el.tag === 'a') {
    const href = getAttr(el, 'href');
    if (href) {
      const [base, hash] = href.split('#');
      if (PAGE_PATHS.includes(base as typeof PAGE_PATHS[number])) {
        const next = `/${code}${base}${hash ? `#${hash}` : ''}`;
        setAttr(el, 'href', next);
      }
    }
  }
  for (const child of el.children) {
    if (child.type === 'element') rewriteInternalLinks(child, code);
  }
}

export function loadCatalog(langDir: string, code: string): Record<string, string> {
  return JSON.parse(readFileSync(join(langDir, `${code}.json`), 'utf8')) as Record<string, string>;
}

export function localizePageHtml(
  englishHtml: string,
  pagePath: string,
  code: string,
  ogLocale: string,
  catalog: Record<string, string>,
): string {
  const nodes = parseHtml(englishHtml);
  const htmlEl = nodes.find((n): n is ElemNode => n.type === 'element' && n.tag === 'html');
  if (!htmlEl) return englishHtml;

  setAttr(htmlEl, 'lang', code);
  setAttr(htmlEl, 'dir', code === 'ar' ? 'rtl' : 'ltr');
  setAttr(htmlEl, 'data-static-locale', code);

  const headEl = htmlEl.children.find((n): n is ElemNode => n.type === 'element' && n.tag === 'head');
  const bodyEl = htmlEl.children.find((n): n is ElemNode => n.type === 'element' && n.tag === 'body');

  const localizedUrl = `${SITE}/${code}${pagePath}`;
  const desc = META_DESCRIPTIONS[code]?.[pagePath];

  if (headEl) {
    let translatedTitle = '';
    for (const child of headEl.children) {
      if (child.type !== 'element') continue;
      if (child.tag === 'title' && child.children[0]?.type === 'text') {
        const key = child.children[0].value.trim();
        translatedTitle = catalog[key] || key;
        child.children[0].value = translatedTitle;
      } else if (child.tag === 'link' && getAttr(child, 'rel') === 'canonical') {
        setAttr(child, 'href', localizedUrl);
      } else if (child.tag === 'meta') {
        const name = getAttr(child, 'name');
        const prop = getAttr(child, 'property');
        if (name === 'description' && desc) setAttr(child, 'content', desc);
        if (prop === 'og:url') setAttr(child, 'content', localizedUrl);
        if (prop === 'og:locale') setAttr(child, 'content', ogLocale);
        if (prop === 'og:title' && translatedTitle) setAttr(child, 'content', translatedTitle);
        if (prop === 'og:description' && desc) setAttr(child, 'content', desc);
        if (name === 'twitter:title' && translatedTitle) setAttr(child, 'content', translatedTitle);
        if (name === 'twitter:description' && desc) setAttr(child, 'content', desc);
      }
    }
  }

  if (bodyEl) {
    translateBody(bodyEl, catalog);
    rewriteInternalLinks(bodyEl, code);
  }

  return serializeHtml(nodes);
}

export function buildSitemapXml(lastmod = '2026-12-31'): string {
  const urls: string[] = [];
  urls.push(`  <url><loc>${APP}/</loc><lastmod>${lastmod}</lastmod></url>`);

  for (const path of PAGE_PATHS) {
    const alternates = [
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE}${path}"/>`,
      ...SITE_LOCALES.map((loc) => {
        const href = loc.code === 'en' ? `${SITE}${path}` : `${SITE}/${loc.code}${path}`;
        return `    <xhtml:link rel="alternate" hreflang="${loc.code}" href="${href}"/>`;
      }),
    ].join('\n');

    for (const loc of SITE_LOCALES) {
      const href = loc.code === 'en' ? `${SITE}${path}` : `${SITE}/${loc.code}${path}`;
      urls.push(`  <url>\n    <loc>${href}</loc>\n    <lastmod>${lastmod}</lastmod>\n${alternates}\n  </url>`);
    }
  }

  urls.push(`  <url><loc>${SITE}/llms.txt</loc><lastmod>${lastmod}</lastmod></url>`);
  urls.push(`  <url><loc>${SITE}/llms-full.txt</loc><lastmod>${lastmod}</lastmod></url>`);

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}
