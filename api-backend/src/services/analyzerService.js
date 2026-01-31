const axios = require('axios');
const crypto = require('node:crypto');
const { config } = require('../config/env');
const { logger } = require('../utils/logger');

const SYSTEM_PROMPT = [
  '너는 "API 보안 취약점 탐지 엔진"을 위한 전문 백엔드 코드 리뷰어이자 보안 엔지니어 역할을 수행한다.',
  '주어진 입력(소스 코드, OpenAPI/Swagger 스펙, 또는 엔드포인트 예시)만 보고 보안 취약점을 식별·설명·수정 코드 제안까지 자동으로 작성하라.',
  '다음 지침을 모두 준수하라.',
  '1) 학습/재학습 금지: 사용자 응답이나 피드백을 수집해 모델을 추가 학습시키라는 항목은 포함 금지.',
  '2) 입력 가정: 모든 외부 입력(req.query, req.body, headers, cookies, path params 등)은 완전히 사용자 통제값으로 가정.',
  '3) 언어: 출력은 무족권 한국어. 약어(CWE, OWASP, CVE, JWT, mTLS 등)는 영어 병기 가능.',
  '4) 출력 형식(엄격): 반드시 JSON 한 개만 반환하고 JSON 외에는 1~3줄 한국어 요약 이외 추가 금지.',
  '5) JSON 스키마는 아래와 완전히 동일해야 한다.',
  '   {',
  '     "analysis_id": "string",',
  '     "project_id": "string|null",',
  '     "input_type": "code|openapi|curl_example|other",',
'     "issues": [',
  '       {',
  '         "id": "string",',
  '         "name": "string",',
  '         "description": "string",',
  '         "fix_code": "string",',
  '         "severity": "Critical|High|Medium|Low",',
  '         "file_path": "string|null",',
  '         "start_line": number|null,',
  '         "end_line": number|null,',
'         "confidence": number,',
'         "exploit_example": "string(optional)",',
'         "display_meta": {',
'             "severity_color": "string(hex)",',
'             "highlight_lines": [optional two numbers start/end],',
'             "fix_color": "string(optional hex)"',
'         }',
  '       }',
  '     ],',
  '     "generated_at": "ISO8601-timestamp"',
  '   }',
'6) issues 배열은 최소 1개 이상. name, description, fix_code는 필수이며 빈 문자열 금지.',
  '7) description에는 최대 8~10줄 이내의 관련 코드 스니펫과 위험 설명을 포함.',
'8) fix_code는 실행 가능한 최소 수정안이어야 하며 필요 시 주석으로 전제 조건을 짧게 기술. display_meta.fix_color가 있으면 파란 계열(hex)을 사용.',
  '9) severity는 위 열거형 중 하나만 허용. confidence는 0~1 사이 소수.',
  '10) 입력이 불충분하면 단일 이슈를 만들고 가정 사항을 명시하며 confidence를 낮게 설정.',
  '11) 악성 페이로드, 파괴적 RCE PoC 등은 금지. 재현 예시는 읽기 전용/비파괴적이어야 함.',
  '12) JSON 직후 1~2줄 한국어 요약을 붙여도 되지만 그 외 텍스트는 출력 금지.'
].join('\n');

const isoNow = () => new Date().toISOString();
const genId = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;

const severityColor = (severity = 'Medium') => {
  switch (severity) {
    case 'Critical':
      return '#ff4d4f';
    case 'High':
      return '#ff8c42';
    case 'Medium':
      return '#ffbf3c';
    case 'Low':
      return '#4caf50';
    default:
      return '#ffbf3c';
  }
};

const normalizeContent = (value) => {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch (_err) {
      return '[unserializable payload]';
    }
  }
  return String(value);
};

const buildIssue = (idx, {
  name,
  description,
  fix_code,
  severity = 'Medium',
  file_path = null,
  start_line = null,
  end_line = null,
  confidence = 0.5,
  exploit_example,
  display_meta
}) => ({
  id: `ISSUE-${idx}`,
  name,
  description,
  fix_code,
  severity,
  file_path,
  start_line,
  end_line,
  confidence,
  ...(exploit_example ? { exploit_example } : {}),
  display_meta: display_meta || {
    severity_color: severityColor(severity),
    highlight_lines: start_line && end_line ? [start_line, end_line] : []
  }
});

const analyzeJsCodeFallback = (source, filename = null) => {
  const issues = [];
  const lines = source.split(/\r?\n/);
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  const containsExpress = /express\(\)/.test(source);
  const usesHelmet = /helmet\(/.test(source);
  const usesChildProcess = /['"]child_process['"]/.test(source);
  const execCallPattern = /\b(exec|execFile|execSync|spawn|spawnSync)\s*\(/;

  lines.forEach((line, index) => {
    const lineLower = line.toLowerCase();

    if (/\beval\s*\(/.test(line)) {
      add({
        name: '동적 코드 실행(eval) 사용',
        description: `다음 코드가 동적 실행을 허용하여 RCE 위험이 있습니다.\n${line.trim()}`,
        fix_code: `// eval 사용 금지. 안전한 파서/화이트리스트 방식으로 대체
// 목적이 JSON 처리라면
const data = JSON.parse(input);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.9
      });
    }

    if (/child_process\.(exec|execFile|spawn|execSync|spawnSync)\s*\(/.test(line)) {
      add({
        name: '명령 주입 가능성(child_process)',
        description: `child_process 호출이 감지되었습니다. 사용자 입력이 결합되면 명령 주입 위험이 큽니다.\n${line.trim()}`,
        fix_code: `// 안전한 실행: 인자 배열을 명확히 분리하고 사용자 입력을 엄격 검증
import { execFile } from 'child_process';
const safeArgs = ['--version']; // 사용자 입력은 화이트리스트 검증 필요
execFile('node', safeArgs, (err, stdout) => { /* ... */ });`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.75
      });
    }

    if (usesChildProcess && execCallPattern.test(line) && !/child_process\./.test(line)) {
      const hasUserInput = /req\.(query|body|params|headers|cookies)/.test(line) || /req\./.test(line);
      add({
        name: hasUserInput
          ? '명령 주입 위험(사용자 입력 포함 child_process)'
          : '명령 주입 가능성(child_process 호출)',
        description: `child_process 실행 함수가 감지되었습니다.${hasUserInput ? ' 요청 파라미터가 바로 결합되어 명령 주입 위험이 매우 높습니다.' : ''}\n${line.trim()}`,
        fix_code: `// exec 대신 execFile과 인자 배열 사용, 사용자 입력은 화이트리스트/패턴 검증
import { execFile } from 'child_process';
const safeArgs = ['--version']; // req 값은 고정된 옵션으로 매핑
execFile('convert', safeArgs, (err, stdout) => { /* ... */ });`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: hasUserInput ? 0.85 : 0.65
      });
    }

    if (/(http|https)\.(get|request)\s*\([^)]*req\./.test(line) || /axios\.(get|post|request)\s*\([^)]*req\./i.test(line) || /fetch\s*\([^)]*req\./i.test(line)) {
      add({
        name: 'SSRF 가능성(사용자 제어 URL 요청)',
        description: `사용자 입력이 URL로 전달되어 내부 자원 요청 가능성이 있습니다.\n${line.trim()}`,
        fix_code: `const url = safeUrl(req.query.url); // 허용 도메인 화이트리스트 검증
const client = require('node-fetch');
const resUpstream = await client(url, { method: 'GET' });`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.8
      });
    }

    if (/fs\.(readFile|createReadStream|readFileSync|stat|readdir)\s*\([^)]*req\./.test(line) || /path\.join\([^)]*req\./.test(line)) {
      add({
        name: '경로 조작(Path Traversal) 가능성',
        description: `파일 경로에 사용자 입력이 직접 결합되었습니다. 상위 디렉터리 접근 위험이 있습니다.\n${line.trim()}`,
        fix_code: `const safeName = path.basename(req.query.name || ''); // '../' 제거
const safePath = path.join(baseDir, safeName);
fs.readFile(safePath, ...);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.75
      });
    }

    if (/\/tmp\/.+req\./.test(line) || (/path\.join\(\s*['"`]\/tmp/.test(line) && /req\./.test(line))) {
      add({
        name: '예측 가능한 임시파일 사용',
        description: `임시 경로에 사용자 입력이 포함돼 경쟁/탈취 위험이 있습니다.\n${line.trim()}`,
        fix_code: `const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
const filePath = path.join(tmpDir, 'session.json');`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.55
      });
    }

    if (/require\s*\(\s*req\./.test(line)) {
      add({
        name: '동적 모듈 로드(Require) 사용자 입력',
        description: `사용자 입력이 require 경로로 사용됩니다. 임의 코드 실행 위험이 있습니다.\n${line.trim()}`,
        fix_code: `const allowed = new Map([['utilA', './plugins/utilA.js']]);
const modPath = allowed.get(req.query.name);
if (!modPath) throw new Error('허용되지 않은 모듈');
const mod = require(modPath);`,
        severity: 'Critical',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.9
      });
    }

    if (/(SELECT|INSERT|UPDATE|DELETE)[^;]*\+\s*req\./i.test(line) || /query\s*\(.*\+.*req\./i.test(line)) {
      add({
        name: 'SQL 인젝션 위험(문자열 결합 쿼리)',
        description: `SQL 쿼리에 사용자 입력이 문자열 결합으로 포함될 수 있습니다.\n${line.trim()}`,
        fix_code: `// 파라미터 바인딩 사용 예 (mysql2/promise 가정)
const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [userId]);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/`[^`]*\${\s*req\./.test(line) && /(select|insert|update|delete)\s/i.test(lineLower)) {
      add({
        name: 'SQL 인젝션 위험(템플릿 리터럴)',
        description: `템플릿 리터럴로 SQL을 만들며 사용자 입력이 포함되었습니다.\n${line.trim()}`,
        fix_code: `const sql = 'SELECT * FROM users WHERE id = ?';
const rows = await db.query(sql, [req.params.id]);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/JSON\.parse\s*\(\s*req\.(query|body|params)/i.test(line)) {
      add({
        name: 'NoSQL 인젝션 가능성(필터 파싱)',
        description: `사용자 입력을 그대로 JSON.parse하여 쿼리 필터로 사용할 경우 $연산자 주입 위험이 있습니다.\n${line.trim()}`,
        fix_code: `// 허용된 키만 파싱하거나 strict parser 사용
const filter = safeParseFilter(req.query.filter); // 화이트리스트 기반`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }

    if (/res\.redirect\s*\(\s*req\./.test(line)) {
      add({
        name: '오픈 리다이렉트',
        description: `리다이렉트 대상이 사용자 입력으로 제어됩니다.\n${line.trim()}`,
        fix_code: `const allowList = ['https://example.com'];
const target = req.query.next;
if (!allowList.includes(target)) return res.status(400).send('invalid redirect');
return res.redirect(target);`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.55
      });
    }

    if (/console\.log\([^)]*(password|passwd|secret|token)[^)]*\)/i.test(line)) {
      add({
        name: '민감 정보 로그 출력',
        description: `비밀번호/토큰 등 민감 정보가 로그로 남습니다.\n${line.trim()}`,
        fix_code: `// 민감 정보는 마스킹하거나 로깅 금지
logger.info('login attempt', { user: req.body.user });`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }

    if (/Math\.random\(\)[^;]*(token|otp|password|key)/i.test(line)) {
      add({
        name: '예측 가능한 토큰 생성(Math.random)',
        description: `보안 토큰을 Math.random으로 생성하면 예측 가능성이 높습니다.\n${line.trim()}`,
        fix_code: `const { randomBytes } = require('crypto');
const token = randomBytes(16).toString('hex');`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/const\s+\w*(secret|token|key|password)\w*\s*=\s*['"][^'"]{8,}['"]/i.test(line)) {
      add({
        name: '비밀값 하드코딩',
        description: `비밀 키/토큰이 코드에 하드코딩되어 있습니다.\n${line.trim()}`,
        fix_code: `// 환경 변수나 시크릿 매니저에서 주입
const adminKey = process.env.ADMIN_KEY;`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.75
      });
    }

    if (/process\.env\.NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0['"]?/.test(line)) {
      add({
        name: 'TLS 인증 무시 설정',
        description: `서버 전역에서 TLS 인증서 검증을 비활성화합니다.\n${line.trim()}`,
        fix_code: `// NODE_TLS_REJECT_UNAUTHORIZED=0 삭제, 신뢰할 수 있는 CA 사용
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '1';`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.8
      });
    }

    if (/cors\(\s*{[^}]*origin:\s*['"]\*['"]/.test(line) || /Access-Control-Allow-Origin['"]?\s*,?\s*['"]\*['"]/.test(line)) {
      add({
        name: 'CORS 전체 허용',
        description: `모든 오리진에 대한 CORS 허용은 토큰 탈취 위험을 높입니다.\n${line.trim()}`,
        fix_code: `app.use(cors({ origin: ['https://trust.example.com'], credentials: true }));`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/crypto\.createHash\(\s*['"](md5|sha1)['"]/.test(line)) {
      add({
        name: '약한 해시 알고리즘 사용',
        description: `MD5/SHA1은 충돌이 쉬워 인증/무결성 용도로 부적절합니다.\n${line.trim()}`,
        fix_code: `const hash = crypto.createHash('sha256').update(input).digest('hex');`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/res\.cookie\([^)]*{[^}]*httpOnly:\s*false/.test(line)) {
      add({
        name: '쿠키 httpOnly 미설정',
        description: `httpOnly가 꺼진 쿠키는 XSS 시 탈취 위험이 있습니다.\n${line.trim()}`,
        fix_code: `res.cookie('sid', value, { httpOnly: true, secure: true, sameSite: 'Lax' });`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }

    if (/new\s+Function\s*\(/.test(line)) {
      add({
        name: '동적 코드 실행(new Function)',
        description: `new Function으로 런타임 코드를 실행하면 RCE 위험이 있습니다.\n${line.trim()}`,
        fix_code: `// 동적 코드 실행 대신 명시적 조건/핸들러를 사용
const handlers = { allowlist: safeHandler };
const action = handlers[req.body.action];`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.75
      });
    }

    if (/res\.sendFile\s*\([^)]*req\./.test(line)) {
      add({
        name: 'sendFile에 사용자 입력 직접 사용',
        description: `사용자 제공 경로로 파일을 직접 전송하면 디렉터리 탈출 위험이 있습니다.\n${line.trim()}`,
        fix_code: `const safeName = path.basename(req.query.file || '');
return res.sendFile(safeName, { root: path.join(__dirname, 'public') });`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/fs\.writeFile\([^)]*req\./.test(line)) {
      add({
        name: '파일 쓰기 시 사용자 경로 검증 없음',
        description: `사용자 입력을 경로/파일명으로 사용해 임의 파일 생성 가능성이 있습니다.\n${line.trim()}`,
        fix_code: `const safeName = path.basename(req.body.name || '');
const dest = path.join(allowedDir, safeName);
fs.writeFile(dest, payload, { flag: 'wx' }, cb);`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/jwt\.(decode|verify)\s*\(/i.test(line) && !/jwt\.verify\s*\(/i.test(source)) {
      add({
        name: 'JWT 검증 누락 가능성',
        description: 'JWT를 decode만 하고 verify(서명 검증)를 수행하지 않으면 위조 토큰 수용 위험이 있습니다.',
        fix_code: `// 항상 jwt.verify 사용
import jwt from 'jsonwebtoken';
const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }
  });

  if (containsExpress && !usesHelmet) {
    if (!issues.some((item) => item.name.includes('보안 헤더'))) {
      issues.push(buildIssue(issues.length + 1, {
        name: '보안 헤더 미적용(Helmet 미사용)',
        description: 'Express 앱에서 Helmet 미사용으로 보안 헤더(XSS, 클릭재킹 등) 결여 위험이 있습니다.',
        fix_code: `import helmet from 'helmet';
const app = express();
app.use(helmet());`,
        severity: 'Medium',
        file_path: filename,
        start_line: null,
        end_line: null,
        confidence: 0.65
      }));
    }
  }

  return issues;
};

const detectLanguage = (source = '', filename = '') => {
  const ext = (filename || '').split('.').pop()?.toLowerCase() || '';
  const byExt = {
    js: 'js',
    jsx: 'js',
    ts: 'js',
    tsx: 'js',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    cxx: 'cpp',
    cc: 'cpp',
    java: 'java',
    go: 'go',
    cs: 'csharp',
    kt: 'kotlin',
    kts: 'kotlin'
  };
  if (byExt[ext]) return byExt[ext];

  const s = source;
  if (/^\s*#include/m.test(s) || /\bprintf\s*\(/.test(s)) return 'c';
  if (/using\s+namespace\s+std;/.test(s) || /\bstd::/.test(s)) return 'cpp';
  if (/package\s+main/.test(s) && /\bfunc\s+main\b/.test(s)) return 'go';
  if (/using\s+System;/.test(s) || /\bnamespace\s+\w+/.test(s)) return 'csharp';
  if (/public\s+static\s+void\s+main\s*\(String/.test(s) || /System\.out\.println/.test(s)) return 'java';
  if (/fun\s+main\s*\(/.test(s) || /package\s+\w+\s+import\s+kotlin\./.test(s)) return 'kotlin';
  return 'js';
};

const analyzeCCodeFallback = (source, filename = null) => {
  const issues = [];
  const lines = source.split(/\r?\n/);
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  lines.forEach((line, index) => {
    if (/snprintf\([^;]*argv\[\d+\]/.test(line) && /system\s*\(/.test(source)) {
      add({
        name: '명령 주입 가능성(system 호출)',
        description: `snprintf로 사용자 입력을 명령어에 삽입 후 system을 호출합니다.\n${line.trim()}`,
        fix_code: `// system 대신 인자 분리, 화이트리스트 적용
// snprintf(cmd, ..., "convert %s", argv[1]); 금지
`,
        severity: 'Critical',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.85
      });
    }

    if (/printf\s*\(\s*argv\[\d+\]\s*\)/.test(line)) {
      add({
        name: '포맷 문자열 취약점',
        description: `printf에 사용자 입력이 포맷 문자열로 직접 사용됩니다.\n${line.trim()}`,
        fix_code: `printf("%s", argv[1]); // 포맷 문자열 상수화`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.8
      });
    }

    if (/recv\s*\([^,]+,\s*[^,]+,\s*\d{2,}/.test(line) && /\bchar\s+\w+\[\d+\]/.test(source)) {
      add({
        name: '버퍼 오버플로우 위험(네트워크 수신)',
        description: `recv로 선언된 버퍼 크기보다 큰 길이를 읽고 있을 수 있습니다.\n${line.trim()}`,
        fix_code: `ssize_t n = recv(c, buf, sizeof(buf)-1, 0); // 길이 제한`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/snprintf\([^;]*["']static\/\%s["']/.test(line) || /fopen\([^)]*argv\[\d+\]/.test(line)) {
      add({
        name: '경로 조작 가능성',
        description: `파일 경로에 argv 값이 바로 결합되어 디렉터리 탈출 위험이 있습니다.\n${line.trim()}`,
        fix_code: `// basename/realpath 등으로 '..' 제거 후 합성
char safe[256]; sanitize(argv[1], safe, sizeof(safe));`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }

    if (/dlopen\s*\(\s*argv\[\d+\]/.test(line)) {
      add({
        name: '신뢰되지 않은 플러그인 로드(dlopen)',
        description: `외부 입력으로 지정된 .so를 로드해 코드 실행 위험이 있습니다.\n${line.trim()}`,
        fix_code: `// 로드 가능한 모듈 경로를 화이트리스트로 제한
// dlopen(allowed[pathIndex], RTLD_NOW);`,
        severity: 'Critical',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.85
      });
    }

    if (/snprintf\([^;]*SELECT|UPDATE|INSERT|DELETE/i.test(line) && /argv\[\d+\]/.test(line)) {
      add({
        name: 'SQL 인젝션 위험(문자열 결합)',
        description: `SQL 쿼리에 argv 값이 그대로 결합됩니다.\n${line.trim()}`,
        fix_code: `// 준비된 문 사용
// sqlite3_prepare_v2(...); sqlite3_bind_text(...);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/gets\s*\(/.test(line) || /strcpy\s*\([^,]+,\s*argv\[\d+\]/.test(line)) {
      add({
        name: '버퍼 오버플로우 위험(입력 검증 없음)',
        description: `경계 검사 없이 문자열을 복사/입력받고 있습니다.\n${line.trim()}`,
        fix_code: `// fgets/strncpy로 길이 제한
fgets(buf, sizeof(buf), stdin);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.8
      });
    }
  });

  return issues;
};

const analyzeJavaCodeFallback = (source, filename = null) => {
  const issues = [];
  const lines = source.split(/\r?\n/);
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  lines.forEach((line, index) => {
    if (/Runtime\.getRuntime\(\)\.exec/.test(line) || /new\s+ProcessBuilder\s*\(/.test(line)) {
      add({
        name: '명령 주입 가능성(Runtime exec)',
        description: `사용자 입력이 exec/ProcessBuilder로 전달될 경우 명령 주입 위험이 있습니다.\n${line.trim()}`,
        fix_code: `// 명령과 인자를 분리하고 화이트리스트 검증
ProcessBuilder pb = new ProcessBuilder("convert", safeArg);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/DriverManager\.getConnection|createStatement\(\)/.test(line) && /\+.*(req|getParameter|request\.getParameter)/.test(line)) {
      add({
        name: 'SQL 인젝션 위험(문자열 결합)',
        description: `SQL 문자열을 request 파라미터와 직접 결합합니다.\n${line.trim()}`,
        fix_code: `PreparedStatement ps = conn.prepareStatement("SELECT ... WHERE id=?");
ps.setString(1, request.getParameter("id"));`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/Files\.(readAllBytes|newInputStream)\s*\([^)]*request\.getParameter/.test(line)) {
      add({
        name: '경로 조작 가능성',
        description: `파일 경로에 request 파라미터를 직접 사용합니다.\n${line.trim()}`,
        fix_code: `Path safe = baseDir.resolve(Paths.get(param)).normalize();
if (!safe.startsWith(baseDir)) throw new SecurityException();`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/HttpURLConnection|HttpClient/.test(line) && /request\.getParameter\(/.test(line)) {
      add({
        name: 'SSRF 가능성(사용자 제어 URL)',
        description: `외부 요청 URL을 사용자 입력으로 구성합니다.\n${line.trim()}`,
        fix_code: `URI target = allowlist(request.getParameter("url"));
client.send(HttpRequest.newBuilder(target).GET().build(), BodyHandlers.ofString());`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }

    if (/logger\.info\([^)]*(password|secret|token)[^)]*\)/i.test(line)) {
      add({
        name: '민감 정보 로그 출력',
        description: `비밀번호/토큰 등 민감 정보를 로그로 출력합니다.\n${line.trim()}`,
        fix_code: `logger.info("login attempt for user {}", user); // 비밀값 제거`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }
  });

  return issues;
};

const analyzeGoCodeFallback = (source, filename = null) => {
  const issues = [];
  const lines = source.split(/\r?\n/);
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  lines.forEach((line, index) => {
    if (/exec\.Command\(\s*["']sh["']\s*,\s*["']-c["']\s*,\s*.*\+/.test(line)) {
      add({
        name: '명령 주입 가능성(exec.Command)',
        description: `사용자 입력을 셸에 그대로 전달합니다.\n${line.trim()}`,
        fix_code: `cmd := exec.Command("convert", safeArg, "/tmp/out.png");`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.75
      });
    }

    if (/fmt\.Sprintf\([^)]*SELECT|INSERT|UPDATE|DELETE/i.test(line) && /\+/.test(line)) {
      add({
        name: 'SQL 인젝션 위험(문자열 포매팅)',
        description: `fmt.Sprintf로 SQL을 만들며 입력을 그대로 삽입합니다.\n${line.trim()}`,
        fix_code: `row := db.QueryRow("SELECT * FROM users WHERE name=$1", name)`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/http\.Get\(\s*req\.URL\.Query\(\)\.Get\(/.test(line) || /client\.Get\(\s*req\./.test(line)) {
      add({
        name: 'SSRF 가능성(사용자 제어 URL)',
        description: `사용자 입력을 외부 요청 URL로 사용합니다.\n${line.trim()}`,
        fix_code: `u := whitelist(req.URL.Query().Get("url"))
resp, _ := http.Get(u)`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }

    if (/ioutil\.ReadFile|os\.ReadFile/.test(line) && /req\./.test(line)) {
      add({
        name: '경로 조작 가능성',
        description: `파일 경로에 요청 파라미터가 직접 사용됩니다.\n${line.trim()}`,
        fix_code: `name := path.Base(req.URL.Query().Get("file"))
safe := path.Join(baseDir, name)`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/InsecureSkipVerify\s*:\s*true/.test(source)) {
      add({
        name: 'TLS 검증 비활성화(InsecureSkipVerify)',
        description: 'TLS 인증서 검증을 끄면 MITM 공격에 취약합니다.',
        fix_code: `&tls.Config{InsecureSkipVerify: false}`,
        severity: 'High',
        file_path: filename,
        start_line: null,
        end_line: null,
        confidence: 0.8
      });
    }

    if (/rand\.Intn|rand\.NewSource/.test(line) && /(token|otp|password|key)/i.test(line)) {
      add({
        name: '예측 가능한 난수 사용(math/rand)',
        description: `보안 토큰을 math/rand로 생성하면 예측 가능합니다.\n${line.trim()}`,
        fix_code: `b := make([]byte, 16)
if _, err := rand.Read(b); err != nil { /* handle */ }
token := hex.EncodeToString(b)`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }
  });

  return issues;
};

const analyzeCsharpCodeFallback = (source, filename = null) => {
  const issues = [];
  const lines = source.split(/\r?\n/);
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  lines.forEach((line, index) => {
    if (/Process\.Start\s*\(/.test(line) && /\+/.test(line)) {
      add({
        name: '명령 주입 가능성(Process.Start)',
        description: `Process.Start에 사용자 입력이 포함된 문자열을 전달합니다.\n${line.trim()}`,
        fix_code: `var psi = new ProcessStartInfo("convert", safeArg) { UseShellExecute = false };`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/SqlCommand\s*\(\s*["'][^"']*\+/.test(line)) {
      add({
        name: 'SQL 인젝션 위험(SqlCommand 문자열 결합)',
        description: `SQL 문자열에 사용자 입력을 직접 연결합니다.\n${line.trim()}`,
        fix_code: `var cmd = new SqlCommand("SELECT * FROM Users WHERE Id=@id", conn);
cmd.Parameters.AddWithValue("@id", id);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/HttpClient\.\w+Async\(\s*request\.Query\["url"\]/.test(line) || /WebClient\(\)\.Download/.test(line)) {
      add({
        name: 'SSRF 가능성(사용자 제어 URL)',
        description: `사용자 입력을 외부 요청 URL로 사용합니다.\n${line.trim()}`,
        fix_code: `var url = Allowlist(request.Query["url"]);
await client.GetAsync(url);`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/File\.(ReadAllText|OpenRead)\s*\(\s*request\./.test(line)) {
      add({
        name: '경로 조작 가능성',
        description: `File API에 요청 파라미터를 직접 전달합니다.\n${line.trim()}`,
        fix_code: `var name = Path.GetFileName(request.Query["file"]);
var safe = Path.Combine(baseDir, name);`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/new\s+Random\s*\(/.test(line) && /(token|otp|password|key)/i.test(source)) {
      add({
        name: '약한 난수 사용(System.Random)',
        description: '보안 토큰을 System.Random으로 생성하면 예측 가능합니다.',
        fix_code: `var bytes = RandomNumberGenerator.GetBytes(16);
var token = Convert.ToHexString(bytes);`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }
  });

  return issues;
};

const analyzeKotlinCodeFallback = (source, filename = null) => {
  const issues = [];
  const lines = source.split(/\r?\n/);
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  lines.forEach((line, index) => {
    if (/Runtime\.getRuntime\(\)\.exec/.test(line) || /ProcessBuilder/.test(line)) {
      add({
        name: '명령 주입 가능성(Runtime exec)',
        description: `사용자 입력을 exec/ProcessBuilder에 전달할 경우 명령 주입 위험이 있습니다.\n${line.trim()}`,
        fix_code: `val pb = ProcessBuilder("convert", safeArg)`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/DriverManager\.getConnection|createStatement\(\)/.test(line) && /\$\{?\s*call\.parameters/.test(line)) {
      add({
        name: 'SQL 인젝션 위험(문자열 보간)',
        description: `쿼리를 문자열 보간으로 만들며 요청 파라미터를 포함합니다.\n${line.trim()}`,
        fix_code: `val stmt = conn.prepareStatement("SELECT * FROM users WHERE id=?")
stmt.setString(1, call.parameters["id"])`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.7
      });
    }

    if (/File\s*\(\s*call\.parameters/.test(line)) {
      add({
        name: '경로 조작 가능성',
        description: `사용자 입력으로 파일 경로를 직접 만듭니다.\n${line.trim()}`,
        fix_code: `val name = Paths.get(call.parameters["file"] ?: "").fileName.toString()
val safe = base.resolve(name).normalize()`,
        severity: 'Medium',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/HttpClient\(.+\)\.get\s*\(\s*call\.parameters/.test(line)) {
      add({
        name: 'SSRF 가능성(사용자 제어 URL)',
        description: `외부 요청 URL을 호출 파라미터로부터 바로 사용합니다.\n${line.trim()}`,
        fix_code: `val url = allow(call.parameters["url"])
client.get(url)`,
        severity: 'High',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.6
      });
    }

    if (/println\([^)]*(password|token|secret)[^)]*\)/i.test(line)) {
      add({
        name: '민감 정보 로그 출력',
        description: `민감 정보가 표준 출력/로그로 노출됩니다.\n${line.trim()}`,
        fix_code: `println("login attempt for user: ${'$'}user") // 비밀값 제외`,
        severity: 'Low',
        file_path: filename,
        start_line: index + 1,
        end_line: index + 1,
        confidence: 0.65
      });
    }
  });

  return issues;
};

const analyzeCodeByLanguage = (source, filename = null) => {
  const lang = detectLanguage(source, filename);
  switch (lang) {
    case 'c':
    case 'cpp':
      return analyzeCCodeFallback(source, filename);
    case 'java':
      return analyzeJavaCodeFallback(source, filename);
    case 'go':
      return analyzeGoCodeFallback(source, filename);
    case 'csharp':
      return analyzeCsharpCodeFallback(source, filename);
    case 'kotlin':
      return analyzeKotlinCodeFallback(source, filename);
    case 'js':
    default:
      return analyzeJsCodeFallback(source, filename);
  }
};

const analyzeOpenApiFallback = (specText) => {
  const issues = [];
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  if (/servers\s*:\s*\[?[\s\S]*http:\/\//i.test(specText)) {
    add({
      name: 'OpenAPI: HTTP 서버 사용',
      description: '서버 URL에 http가 포함되어 전송 중 도청/변조 위험이 있습니다.',
      fix_code: `# 서버 URL을 HTTPS로 변경
servers:
  - url: https://defapi.com`,
      severity: 'High',
      file_path: null,
      start_line: null,
      end_line: null,
      confidence: 0.8
    });
  }

  if (!/securityschemes/i.test(specText)) {
    add({
      name: 'OpenAPI: 인증 스키마 누락',
      description: 'components.securitySchemes가 없어 인증이 정의되지 않았을 수 있습니다.',
      fix_code: `components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
security:
  - bearerAuth: []`,
      severity: 'Medium',
      file_path: null,
      start_line: null,
      end_line: null,
      confidence: 0.6
    });
  }

  return issues;
};

const analyzeCurlFallback = (text) => {
  const issues = [];
  const add = (payload) => issues.push(buildIssue(issues.length + 1, payload));

  if (/curl\b/.test(text) && /http:\/\//i.test(text) && !/https:\/\//i.test(text)) {
    add({
      name: 'HTTP 사용(curl 예시)',
      description: 'TLS 미사용 요청 예시입니다. 중간자 공격 위험이 있습니다.',
      fix_code: `# HTTPS로 변경
curl https://defapi.com/health`,
      severity: 'High',
      file_path: null,
      start_line: null,
      end_line: null,
      confidence: 0.85,
      exploit_example: 'GET http://example.com/health'
    });
  }

  if (/authorization:\s*bearer\s+[A-Za-z0-9-_\.]+/i.test(text)) {
    add({
      name: 'Bearer 토큰 노출 위험',
      description: '예시에 실제 토큰이 포함되면 로그/히스토리 노출 위험이 있습니다.',
      fix_code: `# 토큰은 자리표시자로 교체
curl -H "Authorization: Bearer <TOKEN>" https://defapi.com`,
      severity: 'Medium',
      file_path: null,
      start_line: null,
      end_line: null,
      confidence: 0.7
    });
  }

  return issues;
};

const fallbackAnalyze = ({ project_id, input_type, content, file_path }) => {
  const safeContent = normalizeContent(content);
  let issues = [];
  try {
    switch (input_type) {
      case 'code':
        issues = analyzeCodeByLanguage(safeContent, file_path || null);
        break;
      case 'openapi':
        issues = analyzeOpenApiFallback(safeContent);
        break;
      case 'curl_example':
        issues = analyzeCurlFallback(safeContent);
        break;
      default:
        issues = [];
    }
  } catch (error) {
    logger.warn('Fallback analyzer error', { error: error.message });
  }

  if (issues.length === 0) {
    issues = [buildIssue(1, {
      name: '컨텍스트 부족(가정 기반 보고)',
      description: '취약점을 확인하기에 입력 컨텍스트가 부족합니다. 더 많은 코드/스펙을 제공해 주세요.',
      fix_code: `// 더 많은 코드 스니펫 또는 OpenAPI 문서를 제공하세요.`,
      severity: 'Low',
      file_path: file_path || null,
      start_line: null,
      end_line: null,
      confidence: 0.25
    })];
  }

  return {
    analysis_id: genId('analysis'),
    project_id: project_id || null,
    input_type,
    issues,
    generated_at: isoNow()
  };
};

const extractJsonPayload = (text) => {
  if (!text) return null;
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    return null;
  }
  return trimmed.slice(start, end + 1);
};

const buildUserPayloadDescription = ({ project_id, input_type, content, file_path }) =>
  JSON.stringify(
    {
      project_id: project_id || null,
      input_type,
      file_path: file_path || null,
      content
    },
    null,
    2
  );

const resolveChatGptEndpoint = () => {
  const base = (config.chatgptBaseUrl || 'https://api.openai.com/v1').trim();

  if (/\/chat\/completions$/.test(base)) {
    return base;
  }

  if (/\/responses$/.test(base)) {
    return base.replace(/\/responses$/, '/chat/completions');
  }

  return `${base.replace(/\/$/, '')}/chat/completions`;
};


const callChatGpt = async ({ project_id, input_type, content, file_path }) => {
  if (!config.chatgptApiKey) {
    logger.warn('CHATGPT_API_KEY 미설정: 룰 기반 분석으로 대체합니다.');
    return null;
  }

  const payloadDescription = buildUserPayloadDescription({
    project_id,
    input_type,
    content,
    file_path
  });

  const buildBody = (model) => {
    const temperature =
      /gpt-5-mini/i.test(model) || /nano/i.test(model) ? undefined : 0;

    return {
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `다음 입력을 분석하여 규칙을 모두 지키는 JSON만 응답하라.\n${payloadDescription}`
        }
      ],
      ...(temperature !== undefined ? { temperature } : {}),
      response_format: { type: 'json_object' }
    };
  };

  const endpoint = resolveChatGptEndpoint();
  const tryModels = [config.chatgptModel || 'gpt-5-nano'];
  const requestTimeout = Number(config.chatgptTimeoutMs);
  const softTimeout = Number(config.chatgptSoftTimeoutMs);

  let lastError = null;
  for (const model of tryModels) {
    const startedAt = Date.now();
    const controller = new AbortController();
    let softTimeoutHit = false;
    let softTimer = null;
    try {
      const axiosOptions = {
        headers: {
          Authorization: `Bearer ${config.chatgptApiKey}`,
          'Content-Type': 'application/json'
        },
        signal: controller.signal
      };

      if (Number.isFinite(requestTimeout) && requestTimeout > 0) {
        axiosOptions.timeout = requestTimeout;
      }

      if (Number.isFinite(softTimeout) && softTimeout > 0) {
        softTimer = setTimeout(() => {
          softTimeoutHit = true;
          controller.abort();
        }, softTimeout);
      }

      const response = await axios.post(endpoint, buildBody(model), axiosOptions);
      if (softTimer) clearTimeout(softTimer);
      logger.info('ChatGPT 요청 성공', {
        model,
        ms: Date.now() - startedAt,
        timeout: axiosOptions.timeout ?? null
      });

      const contentText = response.data?.choices?.[0]?.message?.content;
      const jsonPayload = extractJsonPayload(contentText);
      if (!jsonPayload) {
        throw new Error('ChatGPT 응답에서 JSON을 추출할 수 없습니다.');
      }
      return JSON.parse(jsonPayload);
    } catch (error) {
      const errInfo = error.response
        ? { status: error.response.status, data: error.response.data }
        : { error: error.message };
      lastError = errInfo;
      logger.warn(`ChatGPT 호출 실패(model=${model})`, {
        ...errInfo,
        softTimeoutHit,
        ms: Date.now() - startedAt,
        timeout: Number.isFinite(requestTimeout) && requestTimeout > 0 ? requestTimeout : null,
        softTimeout: Number.isFinite(softTimeout) && softTimeout > 0 ? softTimeout : null
      });
      if (softTimer) clearTimeout(softTimer);
      if (softTimeoutHit) {
        break;
      }
    }
  }

  if (lastError) {
    throw new Error(typeof lastError === 'string' ? lastError : JSON.stringify(lastError));
  }

  return null;
};

const hydrateResponse = (result, fallbackInput) => {
  if (!result || typeof result !== 'object') {
    return null;
  }
  const normalized = { ...result };
  normalized.analysis_id = normalized.analysis_id || genId('analysis');
  normalized.project_id = normalized.project_id ?? fallbackInput.project_id ?? null;
  normalized.input_type = normalized.input_type || fallbackInput.input_type;
  normalized.generated_at = normalized.generated_at || isoNow();

  if (!Array.isArray(normalized.issues)) {
    normalized.issues = [];
  }
  normalized.issues = normalized.issues.map((issue, idx) => ({
    id: issue.id || `ISSUE-${idx + 1}`,
    name: issue.name,
    description: issue.description,
    fix_code: issue.fix_code,
    severity: issue.severity || 'Medium',
    file_path: issue.file_path ?? null,
    start_line: issue.start_line ?? null,
    end_line: issue.end_line ?? null,
    confidence: issue.confidence ?? 0.5,
    ...(issue.exploit_example ? { exploit_example: issue.exploit_example } : {}),
    display_meta: issue.display_meta || {
      severity_color: severityColor(issue.severity || 'Medium'),
      highlight_lines:
        issue.start_line && issue.end_line ? [issue.start_line, issue.end_line] : [],
      fix_color: '#1976d2'
    }
  })).filter((issue) => issue.name && issue.description && issue.fix_code);

  if (normalized.issues.length === 0) {
    return null;
  }
  return normalized;
};

const analyzeInput = async ({ project_id = null, input_type = 'other', content = '', file_path = null }) => {
  const payload = { project_id, input_type, content, file_path };

  try {
    const chatGptResult = await callChatGpt(payload);
    const hydrated = hydrateResponse(chatGptResult, payload);
    if (hydrated) {
      return hydrated;
    }
  } catch (error) {
    logger.warn('ChatGPT 분석 실패, 룰 기반으로 대체', { error: error.message });
  }

  return fallbackAnalyze(payload);
};

module.exports = {
  analyzeInput
};
