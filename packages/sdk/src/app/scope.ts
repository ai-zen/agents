export type Undo = () => void;

export type RecordUndo = (undo: Undo) => void;

export class RegistrationScope {
  private readonly undos: Undo[] = [];

  record(undo: Undo): void {
    this.undos.push(undo);
  }

  rollback(): void {
    for (const undo of this.undos.splice(0).reverse()) undo();
  }
}
