export type GridCount = 4 | 6 | 9;
export type StoryRequest = {
  projectId: string; analysisId: string; skuId: string;
  action: 'mode'|'lock'|'undo'|'local'|'get'|'layout'|'edit'|'import'|'generate'|'poll'|'review'|'approve'|'return'|'export';
  auto?: boolean; count?: GridCount; revision?: string; index?: number; text?: string; photoId?: string;
};
export type Beat = { title:string; from:number; to:number; direction:string; image:string;locked?:boolean;canRestore?:boolean };
export type Verdict = { source:string; passed:boolean; comment:string; revision:string };
export type Story = {
  count:GridCount; revision:string; cells:Beat[]; context:string; prompt:string;
  auto:boolean;ai:Verdict|null; human:boolean; pending:boolean; version:number; folder?:string;
};
