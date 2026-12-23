# 穿越火线 · 网页怀旧版 (CrossFire fan remake)

纯浏览器 3D FPS，three.js + Vite。所有模型、贴图、音效都是代码程序化生成的，没有任何外部素材。

## 运行

```bash
npm install
npm run dev
```

然后打开 http://localhost:5173 。第一次点击页面后才会有声音（浏览器限制）。

## 内容

- **模式**：团队竞技、个人竞技、据点争夺（占领 A/B/C 持续得分）、军备竞赛（16 级武器阶梯）、爆破模式、生化模式、挑战模式
- **地图**：运输船、沙漠灰、黑色城镇
- **武器**：AK-47、M4A1-S、AN-94、SG552、MP5、UZI、P90、AWM、巴雷特、SVD、M870、XM1014、M249、沙鹰、USP、Glock-18、军刀、斧头、马来剑、高爆/闪光/烟雾弹，以及火麒麟、黑龙、黄金等神器
- **AI**：4 档难度的机器人，会寻路、压枪、听枪声、蹲射、拉枪线；生化模式里人类会找点位蹲守，僵尸会跳跃追人
- **手感**：机瞄/红点瞄准、弹簧后坐与固定弹道、战术/空仓两套换弹、冲刺、滑铲、翻越、子弹穿透、物理布娃娃
- **战场互动**：拾取敌人掉落的武器、可引爆的油桶、连杀支援（侦察扫描 / 火力补给 / 空中打击）、战斗奖章、每日任务
- **成长**：GP、军衔经验、商城、仓库、战绩，存档在浏览器 localStorage

## 操作

WASD 移动 · 双击 W 冲刺 · 冲刺中按 Ctrl/C 滑铲 · 空格 跳 / 对着矮墙翻越 · Ctrl/C 蹲 · Shift 静步（设置里可改成冲刺）·
左键 射击 · 右键 瞄准/开镜/重击 · R 换弹 · F 检视武器（僵尸为技能）· E 拾取武器、安放/拆除 C4 · G 连杀支援 ·
1-4/滚轮 切枪 · Q 快切 · B 更换装备（出生点/准备阶段）· Tab 计分板 · Esc 暂停

## 开发

- `preview.html?guns=all` / `?gun=ak47&variant=qilin` / `?chars=all` / `?char=zombie&kind=boss&anim=attack` / `?map=transport` — 模型预览
- 模块约定见 `docs/INTERFACES.md`
- `/?debug` — 主页面加调试工具 `window.dbg`（`soak(mode, map, 秒)` 让机器人自动对局并汇报错误，`perf()` 测每帧耗时），只在开发模式生效

### 建模与渲染管线

- `models/sdf.js` 隐式曲面雕刻（人体、手、僵尸）→ `models/soldier.js`、`creature.js`、`viewarms.js`；在 `bake.worker.js` 里后台生成
- `models/kit.js` 倒角零件、网格合并、体素 AO 烘焙；`gfx/surface.js` 是枪械/人物/道具共用的顶点属性 PBR 材质
- `gfx/gi.js` 每张地图烘焙一份天光可见度 + 阳光反弹的 3D 体积；`gfx/enviro.js` 给地图材质加世界空间细节和积水
- `gfx/post.js` HDR 后处理：SSAO、体积光、泛光、自动曝光；`models/ragdoll.js` 布娃娃
- `audio/` 所有音效由 `synth.worker.js` 合成
