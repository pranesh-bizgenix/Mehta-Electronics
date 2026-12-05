/** Exact catalogue proposals only. Human source review and stock checks still apply. */
export function proposeOperationsItems(lines,catalogue){
 return lines.map(line=>{
  const matches=line.productCode?catalogue.filter(item=>item.part_code===line.productCode):[];
  const item=matches.length===1?matches[0]:null;
  const sourceUnit=line.uom?.trim();
  const usableUnit=sourceUnit&&!/^\[.*\]$/.test(sourceUnit)?sourceUnit:null;
  return {lineId:line.lineId,...(item?{itemId:item.id}:{}),quantity:line.quantity??'',uom:usableUnit??item?.uom??''};
 });
}
