'use client';
import Link from 'next/link';
import {useSession} from '@/lib/session';
export function DocumentEmailLink({purpose,recordId}:{purpose:string;recordId:string|number}){
 const {can}=useSession();
 return can('outbound.read')?<Link className="ds-button" data-variant="secondary" href={`/messages?mailPurpose=${encodeURIComponent(purpose)}&recordId=${encodeURIComponent(recordId)}`}>Prepare email draft</Link>:null;
}
