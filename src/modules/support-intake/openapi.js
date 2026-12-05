import {supportPayloadSchema} from './payload-schema.js';
function openApiSchema(value){
 if(Array.isArray(value))return value.map(openApiSchema);
 if(!value||typeof value!=='object')return value;
 const result=Object.fromEntries(Object.entries(value).filter(([key])=>key!=='$schema'&&key!=='const').map(([key,v])=>[key,openApiSchema(v)]));
 if(Object.hasOwn(value,'const'))result.enum=[value.const];
 if(Array.isArray(value.type)){const types=value.type.filter(t=>t!=='null');delete result.type;if(types.length===1)result.type=types[0];else result.anyOf=types.map(type=>({type}));if(value.type.includes('null'))result.nullable=true;}
 return result;
}
export const supportRequestSchema=openApiSchema(supportPayloadSchema);
const caseCommand=properties=>({type:'object',additionalProperties:false,required:['version','reason','kind','payload'],properties:{version:{type:'integer',minimum:1},reason:{type:'string',minLength:3,maxLength:1000},...properties}});
export const supportCaseCommandSchema={description:'Reuse the reviewed Support source. ENQUIRY also requires enquiries.create, an active salesperson and a matched active customer. Exact retries return the existing linked record; changed retries conflict. Warranty/return evidence and invoice gates remain enforced.',oneOf:[
 caseCommand({kind:{type:'string',enum:['ENQUIRY']},payload:{type:'object',additionalProperties:false,required:['assignedTo','lines'],properties:{assignedTo:{type:'integer',minimum:1},notes:{type:'string',maxLength:4000},lines:{type:'array',minItems:1,maxItems:10,items:{type:'object',additionalProperties:false,required:['itemId','description','quantity'],properties:{itemId:{type:'integer',minimum:1,nullable:true},description:{type:'string',minLength:1,maxLength:2000},quantity:{type:'string',pattern:'^\\d{1,14}(?:\\.\\d{1,6})?$'},targetPrice:{type:'string',nullable:true,pattern:'^\\d{1,14}(?:\\.\\d{1,6})?$'}}}}}}}),
 caseCommand({kind:{type:'string',enum:['SUPPORT','WARRANTY','RETURN']},payload:{type:'object',description:'Existing complaint, warranty or return payload; required fields are validated by the canonical operations workflow.'}})
]};
export const supportCaseReceiptSchema={type:'object',required:['id','kind','duplicate'],properties:{id:{oneOf:[{type:'integer',minimum:1},{type:'string',format:'uuid'}]},kind:{type:'string',enum:['ENQUIRY','SUPPORT','WARRANTY','RETURN']},duplicate:{type:'boolean'}}};
export const supportReceiptSchema={type:'object',additionalProperties:false,required:['id','companyId','status','requestKey','revision','duplicate','requiresReview','version'],properties:{id:{type:'string',format:'uuid'},companyId:{type:'string',format:'uuid'},status:{type:'string',enum:['NEEDS_REVIEW','REVIEWED','LINKED','CLOSED','REJECTED']},requestKey:{type:'string'},revision:{type:'integer',minimum:1},duplicate:{type:'boolean'},requiresReview:{type:'boolean'},version:{type:'integer',minimum:1}}};
