const test = require('node:test');
const assert = require('node:assert/strict');
const ask = require('../vault/Scripts/ask_claude.js');

test('ask_claude exports a Templater-compatible function', () => {
  assert.equal(typeof ask, 'function');
});

test('buildQaBaseName never contains brackets [ or ] that break Obsidian wikilinks', () => {
  const name = ask.buildQaBaseName('09', "dpkg-query -W -f='${Package}=${Version}\\n'", '20261219-102149');
  assert.ok(!/[\[\]]/.test(name), `filename must not contain [ or ]: ${name}`);
  assert.ok(name.startsWith('09-'), `expected 09- prefix, got: ${name}`);
});

test('insertInlineMark jumps outside inline code backticks so ❓ link stays clickable', () => {
  const src = "3. 查看版本：`dpkg-query -W -f='${Package}=${Version}\\n' nginx openssh-server > ~/practice/09/core-pkgs.txt`\n";
  const sel = "dpkg-query -W -f='${Package}=${Version}\\n'";
  const linkPath = '学习/linux运维/问答/09-dpkg-query 20261219-102149';
  const r = ask.insertInlineMark(src, sel, linkPath);
  assert.equal(r.replaced, true);
  // 链接必须落在闭合反引号之后，不能把命令切开
  assert.ok(r.content.includes("`dpkg-query -W -f='${Package}=${Version}\\n' nginx openssh-server > ~/practice/09/core-pkgs.txt` [[学习/linux运维/问答/09-dpkg-query 20261219-102149|❓]]"));
});

test('insertInlineMark places link after fenced code block when selection is inside fence', () => {
  const src = "说明\n```bash\ndpkg -S /usr/bin/ss\n```\n后续";
  const r = ask.insertInlineMark(src, 'dpkg -S /usr/bin/ss', '学习/linux运维/问答/09-dpkg 20261219');
  assert.equal(r.replaced, true);
  assert.match(r.content, /```\n\n> 划线提问：\[\[学习\/linux运维\/问答\/09-dpkg 20261219\|❓\]\]\n后续/);
});
