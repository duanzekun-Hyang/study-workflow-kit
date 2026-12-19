#!/usr/bin/env node
/**
 * 可执行教程审计与隔离沙箱真跑验证工具（tools/audit_lessons.js）
 * 注意：CLI 维护工具严格放在 tools/，绝不放入 vault/Scripts/（避免 Templater 加载报错）。
 *
 * 用法：
 *   node tools/audit_lessons.js <项目路径> [--from 10] [--to 32] [--exec-ssh user@host]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const lint = require('../vault/Scripts/lib_lint.js');
const INDEX = require('../vault/Scripts/lib_index.js');

const args = process.argv.slice(2);
const projDir = path.resolve(args[0] || 'E:\\Obsidian_files\\study-with-ai\\学习\\linux运维');
const optVal = (flag, def) => {
  const i = args.indexOf(flag);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
};
const fromNo = Number(optVal('--from', '10'));
const toNo = Number(optVal('--to', '32'));
const sshHost = optVal('--exec-ssh', '');

const chDir = path.join(projDir, '章节');
const checkDir = path.join(projDir, '实操');
const dictPath = path.join(projDir, '概念词表.md');

if (!fs.existsSync(chDir)) {
  console.error(`找不到章节目录：${chDir}`);
  process.exit(1);
}

const dictEntries = fs.existsSync(dictPath) ? INDEX.parseDictionary(fs.readFileSync(dictPath, 'utf8')) : [];
const files = fs.readdirSync(chDir).filter((f) => /^\d+-.*\.md$/.test(f)).sort();

const PRIVILEGED_RE = /\b(sudo|systemctl|ufw|docker|dockerd|certbot|nginx|apache2|mysql|mariadb|apt|apt-get|dpkg|crontab|journalctl|logrotate|openssl|dig|ping|curl|ss|ip|mount|umount|mkfs|swapon|fdisk|parted|nohup|kill)\b|\/etc\/|\/var\/|\/opt\//;

function extractBashBlocks(lecture) {
  return [...String(lecture || '').replace(/\r/g, '').matchAll(/```(?:bash|sh)\n([\s\S]*?)```/g)].map((m) => m[1]);
}

function runInRemoteSandbox(script, mode) {
  // mode: 'exec' = 临时空 HOME 真跑并立即清理；'syntax' = 仅 bash -n 语法校验
  const wrapped = mode === 'exec'
    ? [
      'TMP_SANDBOX="$(mktemp -d /tmp/study-docproof.XXXXXX)"',
      'trap \'rm -rf "$TMP_SANDBOX"\' EXIT',
      'HOME="$TMP_SANDBOX" bash -euo pipefail <<\'DOCPROOF_EOF\'',
      script,
      'DOCPROOF_EOF',
    ].join('\n')
    : [
      'bash -n <<\'DOCPROOF_EOF\'',
      script,
      'DOCPROOF_EOF',
    ].join('\n');
  execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', sshHost, 'bash -s'], {
    input: wrapped.replace(/\r/g, '') + '\n',
    encoding: 'utf8',
    timeout: 20000,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

let failedLessons = 0;
let execPassed = 0;
let syntaxPassed = 0;

for (let i = 0; i < files.length; i++) {
  const f = files[i];
  const uStr = f.match(/^(\d+)/)[1];
  const uNum = Number(uStr);
  if (uNum < fromNo || uNum > toNo) continue;

  const md = fs.readFileSync(path.join(chDir, f), 'utf8').replace(/\r/g, '');
  const prevMds = files.slice(0, i).map((pf) => fs.readFileSync(path.join(chDir, pf), 'utf8'));
  const known = lint.collectKnownCommands(prevMds);

  const lr = lint.lintSkillLesson(md, { knownCommands: known });
  const errors = [...lr.errors];

  // 检查概念词表覆盖
  const dictCount = dictEntries.filter((c) => c.unit === uStr.padStart(2, '0')).length;
  if (dictCount === 0) {
    errors.push(`概念词表.md 缺少第 ${uStr} 课的主讲概念（当前 0 条）`);
  }

  // SSH 沙箱真跑 / bash -n
  if (sshHost) {
    const lec = (md.split('## 讲义')[1] || '').split('## 实操任务')[0] || '';
    const blocks = extractBashBlocks(lec);
    for (let bi = 0; bi < blocks.length; bi++) {
      const code = blocks[bi];
      const isPriv = PRIVILEGED_RE.test(code);
      try {
        if (isPriv) {
          runInRemoteSandbox(code, 'syntax');
          syntaxPassed++;
        } else {
          runInRemoteSandbox(code, 'exec');
          execPassed++;
        }
      } catch (e) {
        const msg = String((e.stderr || e.message || '')).trim().split('\n').slice(-2).join(' | ');
        errors.push(`讲义代码块 #${bi + 1} ${isPriv ? 'bash -n 语法失败' : '隔离沙箱真跑失败'}：${msg}`);
      }
    }
    const checkSh = path.join(checkDir, `${uStr.padStart(2, '0')}-check.sh`);
    if (fs.existsSync(checkSh)) {
      try {
        runInRemoteSandbox(fs.readFileSync(checkSh, 'utf8'), 'syntax');
        syntaxPassed++;
      } catch (e) {
        const msg = String((e.stderr || e.message || '')).trim().split('\n').slice(-2).join(' | ');
        errors.push(`验收脚本 ${uStr}-check.sh bash -n 失败：${msg}`);
      }
    }
  }

  if (errors.length) {
    failedLessons++;
    console.log(`❌ [${uStr}] ${f} (${errors.length} 项):`);
    for (const err of errors) console.log(`   - ${err}`);
  } else {
    console.log(`✅ [${uStr}] ${f} (概念 ${dictCount} 条)`);
  }
}

console.log(`\n汇总：共检查 ${toNo - fromNo + 1} 课 | 失败 ${failedLessons} 课 | 沙箱真跑通过 ${execPassed} 块 | 语法校验通过 ${syntaxPassed} 块`);
process.exit(failedLessons > 0 ? 1 : 0);
