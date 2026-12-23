# 上下文与模型

本页说明会话使用的模型如何确定、思考档位如何设置，以及会话历史中会包含哪些内容。

## 模型的解析层级

| 顺序 | 来源 |
|---|---|
| 1 | 会话记录中的 `modelId` |
| 2 | 助手定义中的 `modelId` |
| 3 | 设置中的 `defaultModel`（按工作区作用域读取） |

三级均无法解析时返回 `model-missing`，并说明缺失的层级。模型必须存在于目录中，且所属端点必须有 `baseUrl`，否则同样返回 `model-missing`；模型所属的 `family` 在当前版本不受支持时返回 `model-family-unsupported`。模型目录说明见[模型目录](../settings/models.md)。

## 思考档位

`thinkingLevel` 是会话记录的字段，内核接受的取值为：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。思考档位按以下优先级取值：会话的 `thinkingLevel` > 助手定义的 `modelParams.reasoningLevel` > 模型的 `defaultParams.reasoningLevel`（模型自带的默认值）。即会话未设置该字段时，使用助手定义的默认思考档位；助手定义也未配置时，使用模型自带的默认值。记录中存有内核不接受的取值时该值不会被使用，系统会记录一条告警，并按「未设置思考档位」发送本次请求。`session.setModel` 会按模型声明的档位校验：模型不支持的档位返回 `thinking-level-invalid`，模型未声明任何档位时返回 `thinking-level-unavailable`。

```
session.setModel { sessionId, modelId?, thinkingLevel? }   // level 为 thinkingLevel 的旧名称，同样接受
```

若模型自带 `reasoningLevels` 清单（出厂模型大多已提供），客户端会据此决定向用户展示哪些档位。

## 会话历史

会话历史的开头在创建会话时确定，之后仅在末尾追加：

1. 助手定义中的 `messages`（通常为一条 `system` 消息）的副本；
2. 根会话（`lineage` 为 `null`）会追加一条**记忆**消息：读取 `<数据根>/v2/memory/memory.md`，作为隐藏的系统消息注入，来源标签为「记忆」。文件超过 4096 个字符时仅取前 4096 个字符并说明内容被截断；文件不存在时会注入一段说明记忆位置与修改方式的文本。该消息同时告知模型：对记忆的修改在之后新建的会话中生效，对当前会话不生效；
3. 调用方提供 `systemPrompt` 时，追加一条隐藏消息。

此后历史仅在末尾变化，前缀保持不变，以便服务方持续命中前缀缓存。记忆仅在创建会话时读取一次，而非每次请求都读取；如需更换记忆，请新建会话或执行[交接](handoff.md)（交接会重新读取记忆）。

助手定义被修改后，宿主会向该定义名下运行中的会话各发送一条通知（`definition-reloaded`），并按新定义重启它们：正在执行的回合会被中断，排队中的消息保留；**新的提示词仅对之后新建的会话生效**，当前会话的提示词不变。重启不会中断该会话的更新流：`session.update` 会补充一条 `_session` 帧（`alive: true`），新会话的更新继续通过同一流发送。
