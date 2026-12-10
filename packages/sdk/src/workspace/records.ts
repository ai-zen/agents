/** 项目行的形状：一行就是一个工作目录与它的身份。 */
/** 一行项目：一个工作目录与它的身份。时间一律是 epoch 毫秒。 */
export interface WorkspaceRow {
  id: string;
  /** 目录归一化之后的绝对路径。没有修改入口：换地方就是另一个项目 */
  cwd: string;
  /** 建行时是创建时刻那串毫秒；人改过之后不再自动改它 */
  name: string;
  createdAt: number;
}
