import nodemailer from 'nodemailer';
import {createHash} from 'node:crypto';
import {AppError} from '../../core/errors.js';
import {pdfPackage} from './document-package.js';

const emailOf=value=>String(value||'').match(/<?([^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>?$/)?.[1]?.toLowerCase();
/** Uses the existing SMTP configuration; mailbox-specific credentials stay in environment secrets. */
export class SmtpOutboundMailer {
 constructor(config,{transportFactory=nodemailer.createTransport}={}){this.config=config;this.transportFactory=transportFactory;}
 get name(){return 'smtp';}
 readiness(mailbox){try{this.account(mailbox);return {passed:true,message:'A sending account is configured for this mailbox.'};}catch{return {passed:false,message:'Configure the original mailbox sending account before sending.'};}}
 account(mailbox){
  const configured=this.config.outboundSmtpAccounts||[];
  const account=configured.find(a=>a.mailbox.toLowerCase()===mailbox?.toLowerCase())??{host:this.config.smtpHost,port:this.config.smtpPort,secure:this.config.smtpSecure,user:this.config.smtpUser,password:this.config.smtpPassword,from:this.config.smtpFrom};
  if(!account.host||!account.from)throw new AppError(503,'PROVIDER_NOT_CONFIGURED','Configure an outbound SMTP account before sending.');
  const from=emailOf(account.from);
  if(!from||/[\r\n]/.test(account.from)||mailbox&&from!==mailbox.toLowerCase())throw new AppError(503,'SENDER_NOT_CONFIGURED','The original receiving mailbox needs its own configured sending account.');
  return {...account,fromAddress:from};
 }
 async send({to,cc=[],subject,text,mailbox,draftId,idempotencyKey,inReplyTo,references,attachments=[]}){
  const pdfs=pdfPackage(attachments);
  const a=this.account(mailbox);
  const transport=this.transportFactory({host:a.host,port:a.port||587,secure:Boolean(a.secure),requireTLS:!a.secure,auth:a.user?{user:a.user,pass:a.password}:undefined,tls:{rejectUnauthorized:true},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000});
  const messageId=`<${createHash('sha256').update(String(draftId)+'|'+idempotencyKey).digest('hex')}@${a.fromAddress.split('@')[1]}>`;
  try{
   const parentIds=typeof references==='string'&&!/[\r\n]/.test(references)?references.split(/\s+/).filter(id=>/^<[^\s<>]+@[^\s<>]+>$/.test(id)):[];
   const chain=[...new Set([...parentIds,inReplyTo])].filter(Boolean).slice(-50).join(' ');
   const info=await transport.sendMail({from:a.from,to,cc,subject,text,messageId,disableFileAccess:true,disableUrlAccess:true,attachments:pdfs.map(({filename,content,contentType})=>({filename,content,contentType})),headers:{'Auto-Submitted':'auto-generated','X-Auto-Response-Suppress':'All'},...(inReplyTo&&/^<[^\s<>]+@[^\s<>]+>$/.test(inReplyTo)?{inReplyTo,references:chain}:{})});
   const accepted=new Set((info.accepted||[]).map(v=>String(v.address??v).toLowerCase()));
   if(![...to,...cc].every(v=>accepted.has(v.toLowerCase())))throw Object.assign(new Error('The provider did not confirm every recipient. Check delivery before retrying.'),{deliveryUncertain:accepted.size>0,code:'PARTIAL_DELIVERY'});
   if(!info.messageId)throw Object.assign(new Error('Provider receipt missing. Check delivery before retrying.'),{deliveryUncertain:true});
   return {messageId:info.messageId};
  }catch(error){
   if(error.deliveryUncertain!==undefined)throw error;
   // A socket failure without a known pre-send stage may follow DATA acceptance.
   // Treat it as uncertain, even when the transport omitted its SMTP command.
   const definitive=['EAUTH','ECONNECTION','ENOTFOUND'].includes(error.code)&&error.command!=='DATA'||error.code==='ESOCKET'&&error.command==='CONN'||error.responseCode>=500;
   throw Object.assign(new Error(definitive?'The mail provider rejected the send. Review its configuration and recipient addresses.':'Delivery could not be confirmed. Do not resend until the provider status has been checked.'),{code:definitive?'PROVIDER_REJECTED':'DELIVERY_UNCERTAIN',deliveryUncertain:!definitive});
  }finally{transport.close?.();}
 }
}
