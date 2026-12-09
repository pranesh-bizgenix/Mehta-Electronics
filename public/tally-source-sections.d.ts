export interface TallySourceSection {id:string;title:string;fields:{key:string;value:string|number|boolean}[]}
export function tallySourceSections(fields:Record<string,unknown>):TallySourceSection[];
export function tallySourceFieldLabel(key:string):string;
