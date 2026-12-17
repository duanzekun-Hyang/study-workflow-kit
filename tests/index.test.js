const test = require('node:test');
const assert = require('node:assert/strict');
const INDEX = require('../vault/Scripts/lib_index.js');

const SAMPLE_DICT = `---
type: 概念词表
---
| 概念 | 匹配词（逗号分隔） | 主讲课 | 一句话定义 |
|---|---|---|---|
| df 与 du 容量排查 | df, du, df -h, 磁盘满 | 07 | df 看超级块全局容量，du 沿目录树累加可见文件大小。 |
| inode 耗尽 | inode, df -i, lsof +L1 | 07 | 海量小文件耗尽索引节点或已删大文件句柄未释放。 |
`;

const SAMPLE_PROGRESS = `
## 课程进度
| 课程 | 状态 | 学习日期 | 复习 D+1 | 复习 D+3 | 复习 D+7 | 复习 D+14 | 测验得分 |
|---|---|---|---|---|---|---|---|
| [[学习/demo/章节/07-磁盘分区与挂载]] | 已测验 | 2026-12-16 | — | 2026-12-19 | 2026-12-30 | 2027-01-15 | 2.5/5 |

## 薄弱点
| 知识点 | 来源 | 日期 | 状态 |
|---|---|---|---|
| df 只看已挂载文件系统，看不到空白云盘 | [[学习/demo/测验/07 读后]] | 2026-12-16 | 待巩固 |
`;

const SAMPLE_CHAPTER = `---
type: 章节
project: "demo"
unit: "07"
---
# 07-磁盘分区与挂载

## 读前问题
1. 猜猜 df 和 du 为什么结果不一样？

## 讲义
### 一、容量排查：\`df\` 与 \`du\`
用 df -h 看挂载点容量，用 du -sh 看目录大小，用 df -i 看 inode。

## 我的总结
这是我手写的总结，绝对不能被索引脚本改动。
`;

const SAMPLE_QUIZ = `---
type: 测验
kind: 读后
unit: "07"
chapter: "[[学习/demo/章节/07-磁盘分区与挂载]]"
settled: 2026-12-16
status: 已完成
---
## 第 1 题
> [!question] 题型：排障分析
> 为什么 df -h 显示根分区 100%，但 du -sh /* 只有 40%？

**我的回答：**
不知道

把握：5/5

> [!failure] ❌ 错误
> 已删除的大文件仍被进程占用句柄，需用 lsof +L1 定位。

## 第 2 题
> [!question] 题型：概念辨析
> 什么时候会磁盘还有空间却报 No space left？

**我的回答：**
inode 耗尽，用 df -i 确认。

把握：4/5

> [!success] ✅ 正确
> 回答准确。

## 测验总结
`;

const SAMPLE_QA = `---
type: 提问
project: "demo"
---
## 原文
为什么 df -h 看不到新挂载的空白盘？
`;

test('lib_index 导出为函数（兼容 Templater）', () => {
  assert.equal(typeof INDEX, 'function');
  assert.equal(INDEX(), INDEX);
});

test('parseDictionary 与词边界匹配（不误匹配 URL 或双链路径）', () => {
  const dict = INDEX.compileDictionary(INDEX.parseDictionary(SAMPLE_DICT));
  assert.equal(dict.length, 2);
  assert.equal(dict[0].unit, '07');
  const hits1 = INDEX.matchConcepts('执行 df -h 检查磁盘，见 https://example.com/inode-guide 与 [[学习/demo/概念/inode 耗尽]]', dict);
  assert.deepEqual(hits1.map((x) => x.c.name), ['df 与 du 容量排查']);
  // 词边界：pdf 不应命中 df
  const hits2 = INDEX.matchConcepts('导出 pdf 文件和 sudo 命令', dict);
  assert.equal(hits2.length, 0);
});

test('buildProjectIndex 生成概念页/题目页/错题本，保留用户手写内容并保持幂等', () => {
  const existingConcept = `---
type: 概念
up: "[[学习/demo/知识地图]]"
created: 2026-12-10
---
# df 与 du 容量排查

${INDEX.AUTO_BEGIN}
旧的自动区
${INDEX.AUTO_END}

## 我的理解
这是永洋手写的理解，重建索引必须一字不差保留！
`;
  const staleGenQ = `---
type: 题目
generated: true
---
过期题目
`;
  const manualQ = `---
type: 题目
---
手写题目不能删
`;
  const files = [
    { path: '学习/demo/章节/07-磁盘分区与挂载.md', content: SAMPLE_CHAPTER },
    { path: '学习/demo/测验/07-磁盘分区与挂载 读后 20261216.md', content: SAMPLE_QUIZ },
    { path: '学习/demo/问答/df疑问.md', content: SAMPLE_QA },
    { path: '学习/demo/概念/df 与 du 容量排查.md', content: existingConcept },
    { path: '学习/demo/题目/已删除测验 第1题.md', content: staleGenQ },
    { path: '学习/demo/题目/手写补充题.md', content: manualQ },
  ];

  const res = INDEX.buildProjectIndex({
    projectDir: '学习/demo',
    projectName: 'demo',
    files,
    dictText: SAMPLE_DICT,
    progressText: SAMPLE_PROGRESS,
  });

  assert.equal(res.stats.concepts, 2);
  assert.equal(res.stats.questions, 2);
  assert.equal(res.stats.wrong, 1);
  assert.deepEqual(res.deletes, ['学习/demo/题目/已删除测验 第1题.md']);

  // 检查概念页：保留用户手写「我的理解」和 up/created，剥离锚点反引号，嵌入原题
  const cWrite = res.writes.find((w) => w.path === '学习/demo/概念/df 与 du 容量排查.md');
  assert.ok(cWrite);
  assert.match(cWrite.content, /这是永洋手写的理解，重建索引必须一字不差保留！/);
  assert.match(cWrite.content, /up: "\[\[学习\/demo\/知识地图\]\]"/);
  assert.match(cWrite.content, /high_conf_wrong: 1/);
  assert.match(cWrite.content, /mastery: "待巩固"/);
  assert.match(cWrite.content, /#一、容量排查：df 与 du\|/);
  assert.match(cWrite.content, /!\[\[学习\/demo\/测验\/07-磁盘分区与挂载 读后 20261216#第 1 题\]\]/);

  // 检查章节正文一字未动，仅写入 concepts frontmatter
  const chWrite = res.writes.find((w) => w.path === '学习/demo/章节/07-磁盘分区与挂载.md');
  assert.ok(chWrite);
  assert.match(chWrite.content, /这是我手写的总结，绝对不能被索引脚本改动。/);
  assert.match(chWrite.content, /concepts:\n  - "\[\[学习\/demo\/概念\/df 与 du 容量排查\]\]"/);

  // 检查问答自动补全 unit 与 concepts
  const qaWrite = res.writes.find((w) => w.path === '学习/demo/问答/df疑问.md');
  assert.ok(qaWrite);
  assert.match(qaWrite.content, /unit: "07"/);

  // 检查幂等性：应用写入与删除后再跑一次，writes 与 deletes 均为 0
  const map = new Map(files.map((f) => [f.path, f.content]));
  for (const w of res.writes) map.set(w.path, w.content);
  for (const d of res.deletes) map.delete(d);
  const files2 = [...map.entries()].map(([p, content]) => ({ path: p, content }));
  const res2 = INDEX.buildProjectIndex({
    projectDir: '学习/demo',
    projectName: 'demo',
    files: files2,
    dictText: SAMPLE_DICT,
    progressText: SAMPLE_PROGRESS,
  });
  assert.equal(res2.writes.length, 0);
  assert.equal(res2.deletes.length, 0);
});
