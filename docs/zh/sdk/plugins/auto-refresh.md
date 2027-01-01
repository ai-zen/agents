# 自动刷新（auto-refresh）

`AutoRefreshPlugin`（id `auto-refresh`）登记设置项 `autoRefreshTools`，并按该设置的档位在会话的内循环或外循环开始时重新扫描该会话所属的工作区，使新加入目录的工具、技能与 MCP 服务器在下一轮请求中可见。需要自动感知目录变化的来源时安装该插件；重新扫描的完整报告见[刷新](../../host/guide/capabilities.md)。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `AutoRefreshPlugin` |
| 插件 id | `auto-refresh` |
| 设置项 | `autoRefreshTools`：`type: "string"`，取值 `inner-loop-start`、`outer-loop-start`、`off`，默认 `inner-loop-start`；`label` 写英文源串 `When the model sees tools, skills or MCP servers added to the directory`，显示时随宿主语言翻出 |
| 管线 | `innerLoopStart`、`outerLoopStart` |
| 服务、路由、通知、事件 | 无（刷新通过 `app.workspaces.reload(workspace_id)` 完成，工作区在该次刷新后发出 `workspace.refreshed`） |
| `needs` | `settings` |

## 档位与生效时机

| 档位 | 重新扫描时机 |
|---|---|
| `inner-loop-start`（出厂值） | 每一轮内循环开始（每次请求之前） |
| `outer-loop-start` | 每一批开始 |
| `off` | 不自动重新扫描，只有 `workspace.reload` 才生效 |

- 档位按会话所属工作区读取（项目层优先，其次用户层与出厂值）；会话没有工作区时读取用户层。
- 同一工作区的刷新会合并：已经有一次刷新在进行时，后续请求等待该次完成，不会重复扫描。
- 写入不认识的档位会被设置模块拒绝；配置文件中已写坏的值按出厂档处理，并记录一行告警说明写入的内容与采用的档位。
- `agents-host` 默认装配该插件（可选插件中的行为类）。

## 与其他模块的关系

- 设置：[设置（settings）](settings.md) 登记与读写该字段，字段含义见[设置](../../host/guide/settings.md)；`label` 的译文由宿主按当前语言提供（见[插件文案](i18n.md)）。
- 工作区：[工作区（workspace）](workspace.md) 的 `reload` 是重新扫描的入口，返回内容见[能力概览与权限](../../host/guide/capabilities.md)；各来源自身的行为见[技能（skills）](skills.md)、[用户工具（user-tools）](user-tools.md)、[MCP（mcp）](mcp.md)。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [刷新](../../host/guide/capabilities.md)
- [设置](../../host/guide/settings.md)
- [插件](index.md)
