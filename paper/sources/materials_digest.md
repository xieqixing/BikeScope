# 论文取材与证据摘要

## 课程要求
用户提供6页《数据可视化与智能交互》期末论文PDF。读取页面图像核对：独立选应用场景，理论+工程；六章（题目摘要300–500字、引言背景、数据预处理特征工程、可视化设计系统实现含交互与AI工作流、案例结果讨论、结论展望）；正文>=6000字含图表和代码说明；A4、小四宋体/Times New Roman、1.5倍行距、2.5cm页边距、编号图表与GB/T7714或APA文献。第3页文字允许PDF/LaTeX/Word，第4页最终提交明确PDF，所以以更严格的PDF提交为最终标准；本环境不能导出PDF，交DOCX与用户手动导出说明。文件学号_姓名_期末论文.pdf，学校eLearning截止2026-12-09 23:59，不自动上传。总分100，选题15、数据20、系统30、分析20、规范开源15。

## 数据来源
UCI Bike Sharing，官方下载https://archive.ics.uci.edu/static/public/275/bike+sharing+dataset.zip，DOI10.24432/C5W894，CC BY4.0。源Readme说明2011–2012、17379小时、731日，与真实文件计算一致。网页实例数17389存在差异，以实际文件为准；网页给出的 (t−t_min)/(t_max−t_min) 与随包 Readme.txt 的 max 分母说法不同；正文统一采用随包 Readme.txt，按 41/50/100/67 倍分母还原摄氏度，并按 1—4 标注季节与天气名称。

## 自动计算证据
全部实验数值见../../results/calc-summary.txt、analysis.json、experiment.json。731日三度量全部一致、小时17379、日731、165空洞、缺失单元格/重复/恒等式违例均0。训练8645(2011)，验证4358(2012H1)，测试4376(2012H2)。纯Node Extra-Trees，固定种子，六候选验证，仅2011拟合。主模型MAE65.314/RMSE108.533/R2 .756，上周naive MAE63.940/RMSE109.164/R2 .753，主模型MAE未优于强基线必须如实讨论。天气回顾模型MAE63.127但实测天气非预测可用，不与部署模型混同。

## 工程核验
web/core.js & tests、src/analyze.js & tests、真实浏览器验证results/browser-validation.json。真实功能146/146，核心17/17，计算26/26，合成浏览器49/49，分别标注不能合并冒充用户实验；无受控用户研究。截图10-dashboard.png和11-agent-evidence.png；全部9幅SVG与同名PNG都是真实计算。无地图、无LLM调用/数据库，只离线规则意图识别+统计证据链（不可冒充大模型）。

## 核实引用
[1] Fanaee-T 2013 Bike Sharing dataset DOI10.24432/C5W894，官方UCI。
[2] Fanaee-T, Gama 2014 Event labeling combining ensemble detectors and background knowledge，Progress in Artificial Intelligence 2:113–127，DOI10.1007/s13748-013-0040-3。源Readme以2013在线版引用，正文采用2014卷页版，说明一致DOI。
[3] Munzner 2014 Visualization Analysis and Design，A K Peters/CRC Press，DOI10.1201/b17511，出版商核实。
[4] Brehmer, Munzner 2013 A multi-level typology of abstract visualization tasks，IEEE TVCG 19(12):2376–2385，DOI10.1109/TVCG.2013.124，CNGB与Medline核实。
[5] Cleveland, McGill 1984 Graphical Perception: Theory, Experimentation, and Application to the Development of Graphical Methods，JASA79(387):531–544，DOI10.1080/01621459.1984.10478080，检索核实。
[6] Geurts, Ernst, Wehenkel 2006 Extremely randomized trees，Machine Learning63:3–42，DOI10.1007/s10994-006-6226-1，出版方摘要核实。
未充分核实的 Visual analysis of bike-sharing systems 条目不进入最终参考清单；不以网页引用类型掩盖未核实的作者、年份与卷页。最终仅采用上列六条已核实来源。

## 本轮交付范围与新增核验
论文写作技能只承接学术结构指导、摘要示例和证据整理，不代写期末论文。新交付为《期末论文_写作框架与证据.docx》，包含六章指导、真实图表与可追溯数字、学生独立写作任务，不是6000字可直接提交论文。原始“全部做好”的论文正文要求仍未完成，需要学生独立撰写。
results/final-engineering-validation.json: status=pass；核心17、分析26、工程9项测试通过（均为合成功能测试），真实数据内存复算与全部9幅SVG逐字节一致；已有146项真实浏览器验收及当前文件哈希一致，本轮未重跑浏览器。代码未选定开源许可证，不宣称已开源。

## 写作边界
提供AI辅助参考稿与工程证据，不伪称学生本人原创、不伪造作者学校指导教师，不保证分数；用户必须独立理解、核验、修改并遵守学校AI使用政策。未发布GitHub、未学校提交、未收到确认邮件。
