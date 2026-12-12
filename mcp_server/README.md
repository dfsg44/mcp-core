# MCP Core — Unified Modular Python MCP Server

خادم MCP بلغة Python (JSON-RPC 2.0 عبر `stdio` و`HTTP/SSE`) مبني بوحدات نطاقية مستقلة (`M1` إلى `M5`) مع قاعدة بيانات SQLite موحّدة وضوابط أمان صارمة.

## الوحدات النطاقية (`mcp_server/modules/`)

- **M1 Core (`m1_core.py` — مفعّلة افتراضياً `MCP_ENABLE_M1=true`)**: الذاكرة الدائمة (`memory_set`/`get`/`delete`)، المهام والتخطيط (`task_add`/`list`/`complete`/`task_plan_mission`)، طابور الموافقات (`approval_request`/`list`/`approve`/`reject`)، نقاط استئناف الجلسات (`session_checkpoint_save`/`get`/`ack`)، الدروس (`lesson_add`/`list`)، الملخص اليومي (`daily_summary_radar`)، ومستورد ملفات JSON/Markdown القديمة (`import_legacy_exports`).
- **M2 Device (`m2_device.py` — مفعّلة عبر `MCP_ENABLE_M2=true`)**: إدارة الملفات (`device_fs_list`/`read`/`write`/`move`/`delete`) داخل جذور `MCP_ALLOWED_ROOTS` فقط، قائمة العمليات، مؤشرات النظام، أداة الطرفية `device_terminal_run` (**معطلة افتراضياً `MCP_ENABLE_TERMINAL=false`**، لا تستخدم `shell=True` إطلاقاً، بمهلة زمنية وقائمة سماح `MCP_COMMAND_ALLOWLIST` وطلب موافقة لما خارجها)، وسجل الخدمات المرجعي (`service_registry_update` — `recordOnly: true` في SQLite فقط).
- **M3 Browser (`m3_browser.py` — اختيارية `MCP_ENABLE_M3=false`)**: أتمتة المتصفح (`browser_navigate`/`snapshot`/`click`/`type`/`screenshot`/`tabs`) مع قائمة نطاقات مسموحة `MCP_BROWSER_ALLOWED_DOMAINS` وبوابة موافقة إلزامية قبل إرسال النماذج أو تسجيل الدخول أو الشراء أو النشر.
- **M4 Business (`m4_business.py` — اختيارية `MCP_ENABLE_M4=false`)**: مسودات يوتيوب وتجهيز مسودة رفع، ملاحظات ومسودات عروض العمل الحر، وخطط المنتجات الرقمية — مع حظر أي نشر/إرسال/تقديم/دفع دون موافقة بشرية صريحة عبر CLI (`server.py approve <id>`).
- **M5 Desktop (`m5_desktop.py` — معطلة افتراضياً `MCP_ENABLE_M5_DESKTOP=false`)**: لقطات الشاشة والنقر والكتابة عبر `xdotool` (`shell=False`) في الوضع المحلي فقط.

## الفصل الواضح للبناء العام (`MCP_BUILD_MODE=public`)

- عند ضبط `MCP_BUILD_MODE=public`، **تُستبعد الوحدات `M2` إلى `M5` بالكامل** وتُكشف أدوات القراءة فقط من `M1` حصراً.
- تفرض كل نقاط `/mcp` و`/sse` (وكافة `/api/*` في بوابة Express) مصادقة `Bearer Token` (`MCP_CLOUD_TOKEN` مع دعم تدوير الرموز `MCP_CLOUD_TOKEN_PREVIOUS`)، وتُرفض الطلبات غير المصادقة برمز `401`، باستثناء `/health` المختصرة.

## أوامر الاختبار والتشغيل

```bash
python3 -m unittest discover -s mcp_server -p "test*.py" -v
MCP_BUILD_MODE=public python3 mcp_server/server.py --check
MCP_BUILD_MODE=cloud python3 mcp_server/server.py --check
```
