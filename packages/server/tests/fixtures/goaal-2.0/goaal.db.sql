PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE workspace (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL,
    order_changed INTEGER NOT NULL,
    files_moved INTEGER NOT NULL DEFAULT 0
  ) STRICT;
INSERT INTO workspace VALUES(1,18,18,1);
CREATE TABLE goals (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    created INTEGER NOT NULL,
    saved_at TEXT NOT NULL
  ) STRICT;
INSERT INTO goals VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b',0,16,1,'2026-11-18T17:16:03.089Z');
INSERT INTO goals VALUES('tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6',1,17,11,'2026-11-18T17:16:03.110Z');
CREATE TABLE deleted_goals (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL
  ) STRICT;
INSERT INTO deleted_goals VALUES('tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9',18);
CREATE TABLE tasks (
    goal_id TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    parent_id TEXT,
    position INTEGER NOT NULL,
    title TEXT NOT NULL,
    completed INTEGER,
    collapsed INTEGER,
    notes TEXT,
    deadline TEXT,
    assignee TEXT,
    review TEXT,
    short_id TEXT,
    code TEXT,
    number INTEGER,
    workers TEXT,
    fields TEXT NOT NULL,
    extra TEXT,
    PRIMARY KEY (goal_id, id),
    FOREIGN KEY (goal_id, parent_id) REFERENCES tasks (goal_id, id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT;
INSERT INTO tasks VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_2ddd3045-25e6-4168-93e7-d867ea2dad48',NULL,0,'Launch the shop 🚀 é✓',0,0,NULL,'2026-12-06T00:00:00.000Z',NULL,NULL,'gl_svq','svq',NULL,NULL,'["id","title","completed","collapsed","deadline","children","code","shortId","lastNumber","attachments"]','{"lastNumber":3}');
INSERT INTO tasks VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_2e32327a-6722-4cfa-be0c-c995e61c47c3','node_2ddd3045-25e6-4168-93e7-d867ea2dad48',0,'Pick a name',1,0,NULL,NULL,NULL,NULL,'gl_svq1',NULL,1,NULL,'["id","title","completed","collapsed","deadline","children","number","shortId"]',NULL);
INSERT INTO tasks VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652','node_2ddd3045-25e6-4168-93e7-d867ea2dad48',1,'Write the texts',0,1,unistr('# Plan\u000a\u000a- [ ] one\u000a- [x] two\u000a\u000a```sh\u000als\u000a```'),NULL,NULL,NULL,'gl_svq2',NULL,2,'[{"id":"agent:claude:max","firstAt":"2026-11-18T17:16:03.089Z","lastAt":"2026-11-18T17:16:03.089Z"}]','["id","title","completed","notes","collapsed","deadline","children","number","shortId","attachments","workers"]',NULL);
INSERT INTO tasks VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_a8d03f76-a15e-43ba-a21b-ad3670979d88','node_1459f386-7054-43f7-bc37-e0e0ab775652',0,'Home page',0,0,NULL,NULL,NULL,NULL,'gl_svq3',NULL,3,NULL,'["id","title","completed","collapsed","deadline","children","number","shortId"]',NULL);
INSERT INTO tasks VALUES('tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','node_4051c188-127c-472b-9d6f-37f3972e481f',NULL,0,'Garden 2027',0,0,NULL,NULL,NULL,NULL,'gl_dpf','dpf',NULL,NULL,'["id","title","completed","collapsed","deadline","children","code","shortId","lastNumber"]','{"lastNumber":1}');
INSERT INTO tasks VALUES('tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','node_0946099c-327f-4f4f-a1d2-de22c2dc3c7d','node_4051c188-127c-472b-9d6f-37f3972e481f',0,'Buy seeds',0,0,NULL,NULL,NULL,NULL,'gl_dpf1',NULL,1,'[{"id":"agent:claude:ada","firstAt":"2026-11-18T17:16:03.110Z","lastAt":"2026-11-18T17:16:03.110Z"}]','["id","title","completed","collapsed","deadline","children","number","shortId","workers"]',NULL);
CREATE TABLE attachments (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    sha256 TEXT,
    content TEXT,
    details TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id, position),
    FOREIGN KEY (goal_id, task_id) REFERENCES tasks (goal_id, id) ON DELETE CASCADE
  ) STRICT;
INSERT INTO attachments VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652',0,'e35a253adbcaaaf58c8f2dc6c83b69179264ebb5783903ea37ddb70b1152e2ad',NULL,'{"id":"attachment_4217d16a-273d-4199-a4b8-940033c9d4c5","name":"dot.png","kind":"image","mime":"image/png","language":null,"encoding":"base64","sha256":null,"size":68,"createdAt":"2026-11-18T17:16:03.032Z"}');
INSERT INTO attachments VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_2ddd3045-25e6-4168-93e7-d867ea2dad48',0,NULL,unistr('#!/bin/sh\u000aecho "é✓"\u000a'),'{"id":"attachment_42a43a68-c75f-42b0-bdf3-f0761451a5e3","name":"run.sh","kind":"script","mime":"text/plain","language":"bash","encoding":"utf8","content":null,"size":23,"createdAt":"2026-11-18T17:16:03.045Z"}');
CREATE TABLE work (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    status_at TEXT,
    request TEXT NOT NULL,
    context TEXT NOT NULL,
    checkpoint TEXT NOT NULL,
    agents TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id)
  ) STRICT;
INSERT INTO work VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652','chat_c11bf80d-d9c3-44a5-b7d4-e4de044509b3','Write the texts','in_progress',2,'2026-11-18T17:16:03.071Z','2026-11-18T17:16:03.086Z','{"messageId":"msg_c074edc9-2f59-4c17-b173-f1aa844772dd","objective":"Work on this together. ✓","acceptanceCriteria":["Done"],"constraints":[]}','{"projectRoot":null,"dataDirectory":"/goaal/data","branch":null,"baseCommit":null,"workingTreeSummary":null,"relatedFiles":[]}','{"throughMessageId":"msg_c074edc9-2f59-4c17-b173-f1aa844772dd","summary":"Request recorded; work has not started.","completedSteps":[],"nextStep":"Read the request, inspect the linked task, and begin the first step.","blockers":[],"decisions":[],"checks":[],"artifacts":[],"pendingOperations":[],"updatedAt":"2026-11-18T17:16:03.071Z"}','[{"id":"claude:max:06912f4c","joinedAt":"2026-11-18T17:16:03.086Z"},{"id":"codex:leo:64459e82","joinedAt":"2026-11-18T17:16:03.093Z"}]');
INSERT INTO work VALUES('tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9','node_3c328147-83ce-4efa-b05d-df3cc1c604c5','chat_e6ca871f-df17-4532-8046-df42a7f8430f','Old idea','ready',1,'2026-11-18T17:16:03.080Z',NULL,'{"messageId":"msg_871facc1-4165-4d10-b106-9f06949a4620","objective":"Work on this together. ✓","acceptanceCriteria":["Done"],"constraints":[]}','{"projectRoot":null,"dataDirectory":"/goaal/data","branch":null,"baseCommit":null,"workingTreeSummary":null,"relatedFiles":[]}','{"throughMessageId":"msg_871facc1-4165-4d10-b106-9f06949a4620","summary":"Request recorded; work has not started.","completedSteps":[],"nextStep":"Read the request, inspect the linked task, and begin the first step.","blockers":[],"decisions":[],"checks":[],"artifacts":[],"pendingOperations":[],"updatedAt":"2026-11-18T17:16:03.080Z"}','[]');
INSERT INTO work VALUES('tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','node_0946099c-327f-4f4f-a1d2-de22c2dc3c7d','work_713f6fa1-cd03-4f44-b691-9952b210161d','Buy seeds','in_progress',1,'2026-11-18T17:16:03.108Z','2026-11-18T17:16:03.108Z','{"messageId":null,"objective":"Buy seeds","acceptanceCriteria":[],"constraints":[]}','{"projectRoot":null,"dataDirectory":"/goaal/data","branch":null,"baseCommit":null,"workingTreeSummary":null,"relatedFiles":[]}','{"throughMessageId":null,"summary":"Work has not started.","completedSteps":[],"nextStep":"Read the task and begin the first step.","blockers":[],"decisions":[],"checks":[],"artifacts":[],"pendingOperations":[],"updatedAt":"2026-11-18T17:16:03.108Z"}','[{"id":"claude:ada:7b453e4d","joinedAt":"2026-11-18T17:16:03.108Z"}]');
CREATE TABLE claims (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id),
    FOREIGN KEY (goal_id, task_id) REFERENCES work (goal_id, task_id) ON DELETE CASCADE
  ) STRICT;
INSERT INTO claims VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652','lease_7b645de8-24bc-4f18-bd90-07c26e36ea25','claude:max:06912f4c','2026-11-18T17:16:03.086Z','2026-11-18T17:18:03.086Z');
INSERT INTO claims VALUES('tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','node_0946099c-327f-4f4f-a1d2-de22c2dc3c7d','lease_aec1674b-e966-4b7c-8f59-f8cadda0c15d','claude:ada:7b453e4d','2026-11-18T17:16:03.108Z','2026-11-18T17:18:03.108Z');
CREATE TABLE messages (
    goal_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    author_kind TEXT NOT NULL,
    author_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    reply_to TEXT,
    body TEXT NOT NULL,
    PRIMARY KEY (goal_id, task_id, sequence),
    UNIQUE (goal_id, id),
    UNIQUE (goal_id, task_id, author_kind, author_id, request_id)
  ) STRICT;
INSERT INTO messages VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652',1,'msg_c074edc9-2f59-4c17-b173-f1aa844772dd','8233e8ed-94f2-4d5b-a77a-5b870877d1a3','user','sam','request','2026-11-18T17:16:03.071Z',NULL,'Work on this together. ✓');
INSERT INTO messages VALUES('tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9','node_3c328147-83ce-4efa-b05d-df3cc1c604c5',1,'msg_871facc1-4165-4d10-b106-9f06949a4620','d047c134-cd73-40dd-9e17-28f5c4a91ba8','user','sam','request','2026-11-18T17:16:03.080Z',NULL,'Work on this together. ✓');
INSERT INTO messages VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652',2,'msg_f2a6730d-b5db-4a19-8dcc-e8d114c27f9b','081ed322-35bf-4390-95d6-b7b380a46192','agent','claude:max:06912f4c','progress','2026-11-18T17:16:03.086Z','msg_c074edc9-2f59-4c17-b173-f1aa844772dd','Claimed this task. Read the checkpoint and newer messages before starting.');
INSERT INTO messages VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652',3,'msg_f68f8d80-ee05-407b-b12a-fa41d474bf04','one','agent','codex:leo:64459e82','progress','2026-11-18T17:16:03.097Z',NULL,unistr('I can take the home page.\u000aIs that fine?'));
INSERT INTO messages VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b','node_1459f386-7054-43f7-bc37-e0e0ab775652',4,'msg_57365055-900a-4d04-bcfb-0c21c1a8436c','two','user','sam','progress','2026-11-18T17:16:03.100Z','msg_f68f8d80-ee05-407b-b12a-fa41d474bf04','Yes, go on.');
CREATE TABLE goal_chats (
    goal_id TEXT PRIMARY KEY,
    saves INTEGER NOT NULL,
    work_changes INTEGER NOT NULL,
    message_changes INTEGER NOT NULL,
    team TEXT,
    shared TEXT
  ) STRICT;
INSERT INTO goal_chats VALUES('tab_58c152ff-5196-4988-aa92-668330032b1b',5,3,4,'{"format":"goaal-team","version":1,"goalId":"tab_58c152ff-5196-4988-aa92-668330032b1b","revision":1,"agents":[{"id":"claude:max:06912f4c","provider":"claude","name":"max","skills":["code","writing"],"tags":[],"updatedAt":"2026-11-18T17:16:03.086Z"}],"tasks":[],"onCall":[]}','{"format":"goaal-shared-chats","version":1,"goalId":"tab_58c152ff-5196-4988-aa92-668330032b1b","revision":0,"members":[],"tasks":[]}');
INSERT INTO goal_chats VALUES('tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9',1,1,1,'{"format":"goaal-team","version":1,"goalId":"tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9","revision":0,"agents":[],"tasks":[],"onCall":[]}','{"format":"goaal-shared-chats","version":1,"goalId":"tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9","revision":0,"members":[],"tasks":[]}');
INSERT INTO goal_chats VALUES('tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6',2,1,0,'{"format":"goaal-team","version":1,"goalId":"tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6","revision":1,"agents":[{"id":"codex:neon:db162f4a","provider":"codex","name":"neon","skills":["vision"],"tags":[],"updatedAt":"2026-11-18T17:16:03.104Z"}],"tasks":[],"onCall":[{"agentId":"codex:neon:db162f4a","provider":"codex","name":"neon","skills":["vision"],"tags":[],"intervalMinutes":15,"wakeMethod":null,"taskId":null,"startedAt":"2026-11-18T17:16:03.104Z","endsAt":"2026-11-19T01:16:03.104Z","lastCheckAt":null,"emptyChecks":0}]}','{"format":"goaal-shared-chats","version":1,"goalId":"tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6","revision":0,"members":[],"tasks":[]}');
CREATE TABLE versions (
    number INTEGER PRIMARY KEY,
    goal_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    tasks INTEGER NOT NULL,
    images TEXT NOT NULL,
    goal BLOB NOT NULL,
    UNIQUE (goal_id, id)
  ) STRICT;
INSERT INTO versions VALUES(1,'tab_58c152ff-5196-4988-aa92-668330032b1b','5a87b95d-b7a7-4ec0-bfa3-ddf50a0da0f3','Launch the shop 🚀 é✓','2026-11-18T17:16:02.987Z',0,'[]',x'1f8b08000000000004136590414e84401045f79ca2d26b3b81067a1a6e60e20d8c2105550c243534428f9bc924dec19d3171ed39bc8927f008a631b871fbffaf573fff9200a8de2f270caa0675f488a28f1e45dd4467a4a8066c9bd2755969fa5e975965755139a7112ba3ad75799ea6b969b3f6f7262cccaa864b02f047983c716388284f8b529b92ad2e32eb7495f34193b30746434885db10002a8c412245dde179ea060803c33af819bedf5f9fe1f3e3ebed658f76fe340b078e557b9495637300d579119cd77f3a31928c53a44f67913d3d8c420b4faa86fb875df3b475589f1ef767ebe09770bbad7294261a09c035b9263fe540942949010000');
INSERT INTO versions VALUES(2,'tab_58c152ff-5196-4988-aa92-668330032b1b','86b6913b-d673-4709-b367-1712d0cf792a','Launch the shop 🚀 é✓','2026-11-18T17:16:03.007Z',1,'[]',x'1f8b08000000000004137d914d6ac3301085f73ec5a07505b6e4ff1b144ae9be943096c6b1a96c25b6924d09f40edd9542d73d476fd213f408c58a1d0269bb12cc9bf7f43ee9290060b51d3a74ac04b6b68886af2d1a763529ad9ea60eab5592ab281175cd93a848795ce439472c044fd35cca3094a28aaaa3c70d44ac84a700e094d05b4d2ba1b596619c709150cae328cd792129e33a4f3342a151c7b98f0060ae75664a6137b8eb5503ae21181bbb81eff7d767f8fcf87a7b595695ed36861c4d556b34234dcd0198b2c6e066bc986b426dda7e4aef77c62cdb4d6bf4403d2be1defb6126b8a02029a4c890a799103c5635f28a42c555512494462ace949cab79eb89e4ae558f80d06347e7fa1ff5ff43f0daaf1847d719cac311cfcffb5d57d1c04a88ce8663630777edbf796d56e37e1bb119ffe0cf398029abfd7f8cfbedf2f017d6453038badbd36501c02138043f546e99856a020000');
INSERT INTO versions VALUES(3,'tab_58c152ff-5196-4988-aa92-668330032b1b','9d0e4a5e-9468-4921-a283-af3f93e4218a','Launch the shop 🚀 é✓','2026-11-18T17:16:03.012Z',2,'[]',x'1f8b0800000000000413a5524d8adb3014defb140f755b812df937371818caecba988444969e635345ca58ca746008f40edd9542d73d476fd213f408c5b21d3c643a9beec4fbf9f4fdbce7088034b63f084f5640f656084df75668f27ee8746aa87a516fb35226196b1a9a25554ed3aa2ca91015a3795e721ec79cd5493deef81e91ace03902b82018ab70cb94523c4e33ca32cc699ae425ad3816549579818229a1d232400010df793da0905b7132b205df22b8d61ee1cf8f6f5fe0d7cfdfdfbfcea3d21e8e1a3d0e541ba11d0ecc0188b45a8ba3bbaa2b144a7766403727ade7e9b6d3aa474356701ff6615270a50239e3ac10342f18a3a96c04ad3196545655867922d342f2895a58bd28b9ebe4271060c40197fd7fd07f4b42e8bd2a63dc5a48d98cf242dd9c0e35f66405c9a2e85adbfb9b10f35e6fdde3434226f9e7796a4c32408cf710d24cd2ac6a7899d322ce529af2a6a0b5e405c5186351174596676ca9f3e2c3c7bef3081e9fbc5bf6dff2c1588f6eb8867770a785599bb5a1700f1bb006c3f36903feb31deabbddceb56ba35d78befce0d57bf85f33d96c1300b932935dcc0ca64e69106955386ef7f83031bc5e9d1b5a38ff614e8e4500e7e81cfd05bcbe6d24b7030000');
INSERT INTO versions VALUES(4,'tab_58c152ff-5196-4988-aa92-668330032b1b','0786a606-3292-4960-9b7e-576a039b7fd6','Launch the shop 🚀 é✓','2026-11-18T17:16:03.016Z',3,'[]',x'1f8b08000000000004139554418ed34010bce715ade1ca48f68cedb1f3029010da1b874d94b43ded246232938d6797955691f8033784c49977f0135ec013d08ced6c20d948f864757597bbaa4b7e9a00b0d6edb7e8d914d8ca211abe7268d8eb806c74a87aac1779d9a4b9685b9ea755c1b3aa2c39622578519452268914755af7337e4fc4a6f03401383258a76921b4d632c9722e722a78961625af2429aecb42110a8d3a2b230500f31b6f020b7b87f7b659835f13746bb783dfdfbf7e869f3f7e7dfb32b6366ebb33e429acdaa2e9286c0ec01a670ceebab3ba26d4666303bbbd3766ec5e6f8cde936553b88df330283853415248a190174a089e352df29a9286375595539136996ae4b05a1c3d2ab9d9341f01c1e2964ef117d6bf2621621765f4532752e6bdbc58b7f7db9af66c0ae949b15bbbbd7f1bcfbc328beee12e6583fcc3d8d55f3252f47988d74cb3bc6a65597095e419cf64ab78dd48c529a1046ba5f22217a73a8f3e7cd86f3c81a747df9de2d77cb0ce5317d2f00a6e0cda999d590eb730076729be3ecec17f72a1be5c2ebbf5cc9a2ebefefd818b79f80f330763c2c4b327fffa82a54e64ab0a8e694e3c9335721469cd51cb422595aa7439a63c8c86e739ed6fdc966087abd384c48e2bee0cf88be222fe625afae9cb8989d8313572cc432803b0b3e4c83139013e1ccdba1841f14c764e2446a29e6420608dd3f197d03ddc0d773d1f1d01839d7f3fe65d4ec23e87c91f5bbe15c5ed040000');
INSERT INTO versions VALUES(5,'tab_58c152ff-5196-4988-aa92-668330032b1b','45bd83f2-33ca-409c-be07-69241a82ed94','Launch the shop 🚀 é✓','2026-11-18T17:16:03.021Z',3,'[]',x'1f8b08000000000004138d54418ed33014ddf7145f668ba5c44ee2a4270009a1d9b198569d9ff8a7ad70e34ee20e238d2a710776088935e7e0269c8023203b491b68674456d67ffecfffbdff94a71900ab6dbb43c7e6c0d616d1f0b545c35e7b64ab7dd561b94af32a4e455df3342e329e1479ce110bc1b32c97328aa428e3b2ef712d119bc3d30ce0c4d0584d2ba1b5965192729152c69338cb792149719d678a5068d4491e280098db3ae359d83b3c34d506dc86a0dbd83dfcfefef533fcfcf1ebdb97f16a65777b438efca8359a8efce400acb2c6e0bebba86b426db68d676f0ec68cb7375ba35b6ad81c6e433f0c0a2e5490145228e499128227558dbca4a8e25551a494c555a22a398c165a4f4a6eb6d54740687047537c3abe6b0fc3f42f2908d855157dd744c9b25717eacd615752cbe6104f8addc6b6ee6dd8f2daacba87fb980dea8fe3ad7e9181a28f4358669ca4452df38cab284d78226bc5cb4a2a4e1145582a9566a998ca3cd9f0a1dd3a02478fae9be2531b265bec27b78e3a1f86577063b059348b86c32d2cc136148e8f4b709facafdfdddd759b4563ba70fcfb81ab71080ffc9f998331bee3ecc9bfbe60ae2359ab8c639c124f64891c455c72d4325351a10a9d8f21f7adfe3b87fd8ddd11ec713d0d48b8f1823b03feacb8803f2bb0efbe9e98809d5223c73cf83200bb488e1c93e3e1e3c9acab111467b24b223112f5240301abac0e7f84eee17ed8eb65eb0818ecdcfb31ef72e6e739cefe00f6332bc2ec040000');
INSERT INTO versions VALUES(6,'tab_58c152ff-5196-4988-aa92-668330032b1b','f16c5ce8-dce3-4313-af1a-93c9e892f69d','Launch the shop 🚀 é✓','2026-11-18T17:16:03.028Z',3,'[]',x'1f8b08000000000004138d53418ed33014ddf7145f668b91632771d2138084d02c9090988e667e62a7ad70ed4ee20e238d2a710776088935e7e02673028e80ec246d6887115116d67ffecf7eef3f3fcc0048e3da0d7a3207b27488862e1d1af232206b15aa1eabebaca8938c370dcd9232a769591414b1e434cf0b211813bc4aaabec7b75a93393ccc000e0cd6297dcd955282a519e599ce699ae4052d85965415b9d4c815aab4881400c4afbd092ce42dee6cbd02bfd2d0addc167efff8f6057efd7cfcfe75dc5abbcdd668afc3551b349d0e370720b53306b7dd595d6954666d233b675c5296d0247bcfd83cfeaf18631f0fdcabb551adb6640e979115065d67dab4e0824ba4b9e49ca67583b4d2aca67559663a4fea54d662208dad077d17ebfa132058dce8293e15e5dbdda0e9395d119b68b33b637a27faae8992ab49ddee36956ec91c9249b15bb9d6bf89b35f9aebeeee362183fafdb8ab1f6fa4ee4312479ca459d98822a79265294d452369550b4935d30c2b29b33ce35399071b3eb46bafc1eb7bdf4df1a90d93d9c663adf3ba0b1179011706edc22e2c854bb80267755cde5f81ffec42fde6e6a65b2dace9e2f2ef038e2139f1f9ffbc1c7c09373a5a726a0b168a8946e614934cd3545448912715452572c94a59aa624c7e680ddff105bc761b0d5b5c4ef311773c63ce801fb59d9817f17f0aecbb9f0e4cc40ea111631c4219809c05478cc109f0fe60d69309e447b273223e12f5240301a99d8a0fb9bbbb1dc67ade3a02063bff6e8cbb9885fbec677f00a35951cb01050000');
INSERT INTO versions VALUES(7,'tab_58c152ff-5196-4988-aa92-668330032b1b','56b0df79-1f3b-452b-b0e2-d839b1f8760b','Launch the shop 🚀 é✓','2026-11-18T17:16:03.041Z',3,'["e35a253adbcaaaf58c8f2dc6c83b69179264ebb5783903ea37ddb70b1152e2ad"]',x'1f8b08000000000004138d55cb8edb3614ddcf5710ea369cf24d4abbee122028b208502099c1cce543b61089722c3a0d1a0cd07fe8ae28d075bfa37fd22fe82714a42d5b633b41050312eee1bdbce7dc43facb0d42553b6e07485583aad508d0e3d5087df522239dcfd104f6411a47256b5b2c69adb0a88dc10035c34a19ce09e1cc52bbcf49db10aa067db941e858218e3e3c30ef3d2742622683c2822a836b1e34f646e900cc8317a69440a84a5dea7395ea35eca25ba3b40e685a8f1bf4ef9fbfff8afefeeb9f3f7e9b97ba71d8f42185dc6a0bfd1472e708556eec7bd84c17711fc0f75d2cd519611a138aa97c4b48537eb7849077c7daebaef7db10ab06bd2f55d181d705b7c019671ab0d28c61e15ac03610875d5dcba0a813daf143d1927ae4f7a6731f10a0084358e24b5269bb3b70fa16af822db8c55ddfef95d8672d98dc2fe27137d8b0ad1a4417c1693d6ed3ab32fb55ff307dfa48ab03fba779d57ebca5f4de2465c454c8bae546614da4c082b71a5bc7350e2410b05a4b25d992e651869fb65d0a2885cf695ae24b1916b32ddbc63185295be43bf4a6877817ef2246efd13d1a63289f9fef51fa79ccf1c7c7c7697d17fba97c3edfe06492339dff9f96075d72472749ce6501e3096fb5c24065c0825bc0c0a8c5e0b9d2a4d6b537b3f3736a7e4e27e0e53804b481d5d21f65c537c439e0276e67e215fcab04f7d9d70d53b0a369f86c871c46a8ba300e9f8d93e1a7a358571dc84ec52e0b3db30da4046e3d8498b201e69399b7b83a83d3f207c1a8f65401669a7b2c685d6310d6e05a10c2b9abbd7072e18f42aa9ccd06557e4cb79bb83a873f74b19c946eb832a3a11bca4553c0efaf64f71057bb9cd8a0e727b66c1da21b7d1757d9e616a6a0c4f9eed31a9854190f5c02931cbc7500d04ae34ccbbc53ce70ab6aaa6ba644b0566ac36bc20370edbdd5c4522a5960e02f2a77bfe4ae94398da5f4e4b60152f03f943f0c4698c2946166de52dd50d5107e4b387bf795b1cfb748791f4c50b9d1178da64f1f0f3d5c8e7f067a98d28ff395c56fb2a79e6efe03602e98a7c5060000');
INSERT INTO versions VALUES(8,'tab_58c152ff-5196-4988-aa92-668330032b1b','12953029-acea-4fb7-a544-0f659bf62717','Launch the shop 🚀 é✓','2026-11-18T17:16:03.046Z',3,'["e35a253adbcaaaf58c8f2dc6c83b69179264ebb5783903ea37ddb70b1152e2ad"]',x'1f8b08000000000004138d554b8edc3610ddcf2918791bcef04fa977d925401078612080dd839e1249b504aba9b6c4768c1803e40ed90501b2ce3972939c204730c8965aea8fed3404b4c0c72ab2de7b55fa7887505675fd0e42b642d9b60368f1b68336fb36228d8dab01ca8dcc0d95acaab0a485c2a2c8730c5030ac54ce39219c95b43cc684deb96c853ede2174cae03beb36cc5acb89909849a7b0a02ac705771adb5c6907cc8215794a8150169ad0c62cd98f70f0a646a17668a8bb3dfaefaf3f7e43fffcfdef9fbf4f5b4db7dbb72eb878d50adac1c59b239499ae6d613f5cad5b07b66d7ccace08d398504ce52b4256e9b92784bc3ee5ae9bd6f6ce672bf4266545635d57b539ce38d38095660c0b53012e1d31d81485748a1aa10d1f93a6d0537d2f1bf31601f2b0734b7c5954e80f634d5faa2b618bdafca16d8f4c1ca316953c2ed6fd6157ba3e5b21ba581ceaae0f3f24edb7ed6678ff8e6663f5cfd3aea3bc29f5d12449622a6451f15c614da4c082571a97866bec8823506a2d9564cb324f34fcdc37c1a1e03e8461892f6958689b8ef55d7043b4c80bf4b205bff66b8fd11bf4883aefd2eb8747147ee9e2fad3d3d350af7d3ba4d7f30366935cf0fcffb81c7989379a29b9a405724b78a515062a1d16bc040c8c96182c579a14bab0f9e4fc181a7f73077cdfed1cdac376e98fb4e30be48cf85cdb057909ff6c81c7e8db8649d8c9347cb2435c4628bb320e9f8c13e1e71359371dc8e664d789ce6c032180a977ce876880a933e311373598b76f04a3da520598696eb1a045814194392e04219c9bc20a2317fe4845a5de5ca1cc76e17eefb797f0dbc6a74e69763734da35bb346812f87023ba05bf3dc4c0153aefd874b4f3a6b38ddf469b973038252e4f1f6a605245dc71094c72b0a501804ae626af9835cae4bc5405d50553c295a5d4392f0877c0b5b5a52625a5923906f62a73f36bbc95ca6759d29d4cef2038fb5dfa6030c214a60cb3fc15d52baa5684df13ce5e7f46f6698aa4ffd10499e96ce26878ff6ebcc3b5fc13d0c2107e9a46d6e8be6cd6776987d90ae3676cdeb6110c04079563a36585052b092e6dc57145b4a2425290ee6c5c4f16e80ffe7ea8174c6593fa83e99b7d582293f471a83dec5b68fc125de81e953dcbb954fd10aae568c84ce783f389fb17df3c948d7f8893cd99ba43eb2c7d17d7d9faeca4e1a8235bf46af6750d853c69786cdbc7bbd8c0cf779f0060ea725632080000');
INSERT INTO versions VALUES(9,'tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','903c0ccc-bc2b-4662-a321-50dfa45487fa','Garden','2026-11-18T17:16:03.053Z',0,'[]',x'1f8b080000000000041365904d6e83400c46f79cc29a7547627e0a840b543d43542133f610248741305945b97b355464d3edfbece74f7e56002aa6ed8e59f5a0a684287a4a28eaa32433159a711ca2b3c13a536bd38c567b6c4877e451b7183a5bbb661cb9f9dbc91bb3eae15901bc0d4b221e7cfd6982e93a6d6c1bb46feda82fd444eddae82ead65df99782800549eb3148bfac28d78397148f7553873a91551762e2d01544822b8eeff383192cc4b312d0f9173fa360b6dbca81eae3f274b74dca3f5dd61bfa52d7f1f1f9864284105f0aa5ed52f7f3c1e1e35010000');
INSERT INTO versions VALUES(10,'tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','34b7a6fc-83c3-4613-a993-df431df50b6a','Garden','2026-11-18T17:16:03.057Z',1,'[]',x'1f8b08000000000004137d91cd6ac3301084ef7e8a45e70aac9f5ab68fbd945efa02a50459bb4a0c8a656ce55042debd58714c68da9e04b39ad137da7301c07c9c8e36b116d83e5a1bf83edac09e96498f8b9a6cb7f34a3aa944c945d549ae6d85bc466db9b1ae96a5aaba8eaaab274d44ac857301b0250c1169a7cb67e1445d73218de3dac88e375879ae8c578d91a46be17304004b7d0a4b0a7bb513d270935d3c8e81122d58de8699164a00e66208769c1f74248ba11f96a4e114c2edf6a10f38d1c05af8c87e58697f12978daecaa6715c49e3b9f6da732b507224299d44a79cc1152d5b37ea97d317cc4438df4fff80ffaf409efd5ae2eaba2bf2792d97f5e174ec68622d883b713ec429bde585eec30e472fd85afe92cf3580b988f9e771dcb6f160bded23d839bd6f8f150097e2527c034fb2acd654020000');
INSERT INTO versions VALUES(11,'tab_2188dfcd-9a67-4bf6-ad0c-4deb96f077e9','2ee21e29-3912-4922-b187-de01f31d7d88','Old idea','2026-11-18T17:16:03.064Z',0,'[]',x'1f8b08000000000004136590cd6ac4300c84ef7e0ae1730dc9c69bbf37d8531fa094a05872d6a0d84be21ecab2ef5e9c925e7a9d91be19e6a900b44fdb8a598fa0978428664928faad38818a9a719e2e75df937764066c3b6367df1aa4ca194b3c0fadafba8e87df9fbc31eb119e0ae08f1013f1d4b8e6d2d7b6337de3d858f668e6ea4a867ce35ceddacabaeb8100d039642914fd2e0481184fc3a5f5219cb914f3283b979e00da25117cecff74622409b1b0e297c8797d0f421b473dc2c7e7a9253a12bfe37a86edf7b4e5dbb1c122533114c04bbdd40f4ca3c13737010000');
INSERT INTO versions VALUES(12,'tab_58c152ff-5196-4988-aa92-668330032b1b','8de0aaf7-44bc-4f1e-933b-fb543d37458d','Launch the shop 🚀 é✓','2026-11-18T17:16:03.050Z',3,'["e35a253adbcaaaf58c8f2dc6c83b69179264ebb5783903ea37ddb70b1152e2ad"]',x'1f8b08000000000004138d554d8edb3614decf2958655bcef09f9277ddb540516411a040e281e789a42c2132e548741a3418a077e8ae28d075cfd19bf4043d42405ab2e49f24350458e0e37be4f7f39e3ede2194555dbf8390ad50b6ed005abceda0cdbe8d91c6c6d500e546e6864a565558d2426151e439062818562ae79c10ce4a5a1e7342ef5cb6421fef103a55f09d751b66ade54448cca453585095e3823b8d6daeb40366c18a3c9540280b4d686395ec47387853a3503b34d4dd1efdf7d71fbfa17ffefef7cfdfa7ada6dbed5b175cbc6a05ede0e2cd11ca4cd7b6b01faed6ad03db363e556784694c28a6f21521abf4dc13425e9f6ad74d6b7be7b3157a93aaa211d71536c719671ab0d28c61612ac0a523069ba2904e5123b4e163d1947ac2f7b2316f11200f3bb78c2f4185fe3062fa12ae145b60f387b63d3271cc5a20795cacfbc3ae747db64274b138d45d1f7e48da6fdbcdf0fe1dcd46f4cfd3aea3bca9f4d12449622a6451f15c614da4c082571a97866bec8823506a2d95644b98271a7eee9be092cac17d08c372cf928a85bee968df0537449bbc402f5bf06bbff618bd418fa8f32ebd7e7844e1972eae3f3d3d0df5dab7437a3d3f6036ca05d7ff8fcf919b78a399964b6a20b784575a61a0d261c14bc0c06889c172a549a10b9b4fee8fa9f13777c1f7ddcea13d6c971e493bbe40ce189fb15d9097e29f0578ccbe6d9a143b19874f9688cb086557e6e1937962f8f944d64d17b2b9d875a133eb400860ea9df3211a60eace78c44d0de6ed1bc1a8b65401669a5b2c68516010658e0b4108e7a6b0c2c8853f12a8d49f2b94d92edceffdf632fcb6f1a95b9add0d8d76cd2e0d9b147cb891dd82df1e62e20a9d776d3ada79d3d9c66fa3cd4b189c1297a70f3530a962dc71094c72b0a501804ae626af9835cae4bc5405d50553c295a5d4392f0877c0b5b5a52625a5923906f6aa72f36bbc95ca6759d29d4cef2038fb5dfa6830c214a60cb3fc15d52baa5684df13ce5e7f46f66992a4ffd10499e96ce26878ff6ebcc3b5fc53a08521fc348dadd17dd9acefd20eb315c64fd9bc6d2318080e2ac746cb0a0b56125cda8ae38a684585a420ddd9c89e2cd01ffcfd502f98ca26f507d337fbb08c4cd2c7a1f6b06fa1f1cbe842f7a8ec59cda5ea87502d4743663a1f9c4fdcbff8e6a16cfc439c6cced41d5a67e9dbb8ced667270d471dd9a257b3af6b28e449c363db3edec5067ebefb044c0f858136080000');
INSERT INTO versions VALUES(13,'tab_f32c2310-16b2-4a6d-8d4a-7ac82036bbe6','0a7358fc-1e76-4996-ad47-c22211bab331','Garden 2027','2026-11-18T17:16:03.060Z',1,'[]',x'1f8b08000000000004137d514b6ac33014dcfb140fad2bb03eb56c2fbb29ddf402a50459ef29312896b1954509b97bb1e298d0b45d096634a319cdb900603e4e479b580b6c1fad0d7c1f6d604f0bd3e38226dbedbc924e2a51725175926b5b21af515b6eacab65a9aaaea3eaaa4913116be15c006c0e4344dae9f2593851d75c48e3b836b2e30d569e2be3556324e95af86c01c0529fc2e2c25eed8434802ca5b9712e1ec74089966cde869996a800ccc510ec383fe04816433f2c76c32984dbed431f70a281b5f091f5b046fe19bb6c7455368de34a1acfb5d79e5b81922349e9243ae50caed1b2748bfe72fa829908e77bf68ff0ff15c8dcaf25aeaabb229fd772191f4ec78e26d682b803e7439cd25b5e751f76387ac1d6f2977cae06cc45ccdf8fe336c983f4b647b0737adf1e2b002ec5a5f806a9918b8059020000');
CREATE INDEX tasks_parent ON tasks (goal_id, parent_id, position);
CREATE INDEX tasks_short_id ON tasks (short_id) WHERE short_id IS NOT NULL;
CREATE INDEX tasks_assignee ON tasks (assignee) WHERE assignee IS NOT NULL;
CREATE INDEX attachments_sha256 ON attachments (sha256) WHERE sha256 IS NOT NULL;
CREATE INDEX work_task ON work (task_id);
CREATE INDEX messages_reply ON messages (goal_id, reply_to) WHERE reply_to IS NOT NULL;
COMMIT;
PRAGMA user_version = 1;
