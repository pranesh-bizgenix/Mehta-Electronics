/** Match tally_flatten_fields JSON Pointer paths before the bounded SQL write.
 * Raw JSON remains unchanged; permission filtering stays in the existing DB trigger.
 */
export function tallyFlatFields(value,prefix=''){
  // Use the same JSON representation sent by postgres.js (including Date,
  // undefined object members and array holes) before preparing field paths.
  const serialized=JSON.stringify(value);
  const result=Object.create(null),pending=serialized===undefined?[]:[[prefix,JSON.parse(serialized)]];
  while(pending.length){
    const [path,node]=pending.pop();
    if(node!==null&&typeof node==='object'){
      const entries=Array.isArray(node)?Array.from(node.entries(),([key,item])=>[String(key),item]):Object.entries(node);
      if(!entries.length){result[path]=node;continue;}
      for(const [key,item] of entries){
        if(item===undefined)continue;
        pending.push([path+'/'+key.replaceAll('~','~0').replaceAll('/','~1'),item]);
      }
    }else if(node!==undefined)result[path]=node;
  }
  return result;
}
