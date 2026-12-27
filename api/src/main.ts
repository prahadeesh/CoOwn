import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Pool, PoolClient } from 'pg';
import * as jwt from 'jsonwebtoken';
import {OAuth2Client} from 'google-auth-library';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as nodemailer from 'nodemailer';
import multer from 'multer';
@Module({}) class Root {}
const db=new Pool({connectionString:process.env.DATABASE_URL});
const secret=process.env.SESSION_SECRET||process.env.JWT_SECRET||'dev-only';
const money=(v:any)=>{const n=Number(v);if(!Number.isFinite(n)||n<=0||Math.abs(Math.round(n*100)-n*100)>0.000001)throw Error('Enter a positive amount with at most two decimals');return Math.round(n*100)};
const q=async(sql:string,args:any[]=[],c:any=db)=> (await c.query(sql,args)).rows;
const fail=(msg:string):never=>{throw Error(msg)};
const assert=(v:any,msg:string)=>{if(!v)fail(msg)};
const auth=async(req:any,res:any,next:any)=>{try{const payload=jwt.verify((req.headers.authorization||'').replace('Bearer ',''),secret) as any;const user=(await q("SELECT u.id,u.status FROM users u JOIN user_sessions s ON s.user_id=u.id WHERE u.id=$1 AND s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()",[payload.id,payload.jti]))[0];assert(user&&user.status==='active','Sign in required or account suspended');req.user=user.id;req.sessionId=payload.jti;next()}catch(err:any){res.status(401).json({error:err.message==='Sign in required'||err.message==='Account suspended'?'Sign in required':err.message||'Sign in required'})}};
const member=async(c:any,p:string,u:string)=>{const x=await q("SELECT * FROM owners WHERE property=$1 AND user_id=$2 AND status='active'",[p,u],c);assert(x.length,'You are not a property co-owner');return x[0]};
const tx=async(fn:(c:PoolClient)=>Promise<any>)=>{const c=await db.connect();try{await c.query('BEGIN');const result=await fn(c);await c.query('COMMIT');return result}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}};
const audit=async(c:any,p:string,u:string,event:string,detail:any)=>q('INSERT INTO audit(property,actor,event,detail) VALUES($1,$2,$3,$4)',[p,u,event,JSON.stringify(detail)],c);
const transport=nodemailer.createTransport({host:process.env.SMTP_HOST||'mailpit',port:Number(process.env.SMTP_PORT||1025),secure:false});
const mail=async(to:string,subject:string,text:string)=>transport.sendMail({from:'CoOwn <coown@local.test>',to,subject,text});
const uploadDir=process.env.UPLOAD_DIR||'/app/uploads';fs.mkdirSync(uploadDir,{recursive:true});
async function apply(c:any,r:any){const p=r.payload,property=r.property;const type=r.type;
 if(type==='installment'){const amt=money(p.amount);const ins=await q('INSERT INTO installments(property,label,due,amount) VALUES($1,$2,$3,$4) RETURNING id',[property,p.label,p.due,amt],c);const owners=await q('SELECT * FROM owners WHERE property=$1 ORDER BY user_id',[property],c);let used=0;for(let i=0;i<owners.length;i++){const amount=i===owners.length-1?amt-used:Math.floor(amt*owners[i].bps/10000);used+=amount;await q('INSERT INTO obligations VALUES($1,$2,$3)',[ins[0].id,owners[i].user_id,amount],c)} }
 else if(type==='installment_correction'){
   const original=(await q('SELECT * FROM installments WHERE id=$1 AND property=$2 FOR UPDATE',[p.original,property],c))[0];
   assert(original,'Installment is not available for this property');
   const label=String(p.label||'').trim();
   assert(label&&label.length<=200,'Enter an installment label of at most 200 characters');
   assert(/^\d{4}-\d{2}-\d{2}$/.test(String(p.due||'')),'Enter a valid due date');
   const amount=money(p.amount);
   const allocated=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE installment=$1',[original.id],c))[0].n);
   assert(amount>=allocated,'Corrected schedule amount cannot be less than the amount already allocated');
   const obligations=await q('SELECT user_id,amount FROM obligations WHERE installment=$1 ORDER BY user_id',[original.id],c);
   const obligationTotal=obligations.reduce((sum:any,row:any)=>sum+Number(row.amount),0);
   assert(obligationTotal>0,'Installment obligations are unavailable for correction');
   let used=0;
   for(let i=0;i<obligations.length;i++){
     const share=i===obligations.length-1?amount-used:Math.floor(amount*Number(obligations[i].amount)/obligationTotal);
     used+=share;
     await q('UPDATE obligations SET amount=$3 WHERE installment=$1 AND user_id=$2',[original.id,obligations[i].user_id,share],c);
   }
   await q('UPDATE installments SET label=$2,due=$3,amount=$4 WHERE id=$1',[original.id,label,p.due,amount],c);
   return {installment:original.id,before:{label:original.label,due:original.due,amount:Number(original.amount)},after:{label,due:p.due,amount}};
 }
 // SIMPLE_PROPERTY_PAYMENT_FLOW: payment and installment allocation are one atomic approval operation.
 else if(type==='payment'){
   await member(c,property,p.payer);await member(c,property,p.beneficiary);
   assert(String(p.ref||'').trim(),'Bank transaction reference required');
   const dup=await q('SELECT id FROM payments WHERE property=$1 AND payer=$2 AND lower(ref)=lower($3) AND amount>0 AND corrects IS NULL',[property,p.payer,p.ref],c);
   assert(!dup.length,'Duplicate bank reference for this payer and property');
   const amount=money(p.amount);
   const rows=await q('INSERT INTO payments(property,payer,beneficiary,amount,ref,paid_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',[property,p.payer,p.beneficiary,amount,p.ref,p.paid_at],c);
   const paymentId=rows[0].id;
   // Most payments are allocated immediately. A user may explicitly choose general/unallocated.
   const lines=Array.isArray(p.lines)?p.lines:[];
   let applied=0;
   for(const line of lines){
     const n=money(line.amount);applied+=n;
     const installment=(await q('SELECT amount FROM installments WHERE id=$1 AND property=$2',[line.installment,property],c))[0];
     assert(installment,'Selected installment does not belong to this property');
     const already=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE installment=$1',[line.installment],c))[0].n);
     assert(already+n<=Number(installment.amount),'Allocation exceeds the installment outstanding amount');
     await q('INSERT INTO allocations(property,payment,installment,amount) VALUES($1,$2,$3,$4)',[property,paymentId,line.installment,n],c);
   }
   assert(applied<=amount,'Installment allocations exceed payment amount');
 }
 else if(type==='allocation'){const payment=(await q('SELECT * FROM payments WHERE id=$1 AND property=$2',[p.payment,property],c))[0];assert(payment,'Payment unavailable');const available=Number(payment.amount)-(await q('SELECT COALESCE(SUM(amount),0) AS n FROM allocations WHERE payment=$1',[p.payment],c))[0].n;let sum=0;for(const line of p.lines){const amount=money(line.amount);sum+=amount;const ins=(await q('SELECT * FROM installments WHERE id=$1 AND property=$2',[line.installment,property],c))[0];assert(ins,'Installment not in property');const allocated=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE installment=$1',[line.installment],c))[0].n);assert(allocated+amount<=Number(ins.amount),'Installment would be over-allocated');await q('INSERT INTO allocations(property,payment,installment,amount) VALUES($4,$1,$2,$3)',[p.payment,line.installment,amount,property],c)}assert(sum<=available,'Payment would be over-allocated')}
 else if(type==='reimbursement'){await member(c,property,p.debtor);await member(c,property,p.creditor);assert(p.debtor!==p.creditor,'Choose two different owners');const debt=await pairDebt(c,property,p.debtor,p.creditor);assert(money(p.amount)<=debt,'Reimbursement exceeds outstanding debt');await q('INSERT INTO reimbursements(property,debtor,creditor,amount,ref,paid_at) VALUES($1,$2,$3,$4,$5,$6)',[property,p.debtor,p.creditor,money(p.amount),p.ref,p.paid_at],c)}
 else if(type==='ownership'){const rows=p.shares;assert(Array.isArray(rows)&&rows.length>=1,'At least one owner required');assert(rows.reduce((a:any,b:any)=>a+Number(b.bps),0)===10000,'Ownership must total 100%');for(const x of rows){const active=(await q("SELECT id,status FROM users WHERE id=$1 AND status='active'",[x.user_id],c))[0];assert(active,'All owners must be active platform members')}await q("UPDATE ownership_versions SET effective_to=now() WHERE property=$1 AND effective_to IS NULL",[property],c);await q('DELETE FROM owners WHERE property=$1',[property],c);for(const x of rows)await q("INSERT INTO owners(property,user_id,bps,status) VALUES($1,$2,$3,'active')",[property,x.user_id,x.bps],c);await q('INSERT INTO ownership_versions(property,shares,effective_from) VALUES($1,$2,now())',[property,JSON.stringify(rows)],c);await q('UPDATE properties SET quorum=$2 WHERE id=$1',[property,rows.length===1?1:Math.max(1,Math.min(rows.length-1,Number(p.quorum)||1))],c)}
 else if(type==='correction'){
   assert(['payment','reimbursement'].includes(p.kind),'Invalid correction kind');
   const table=p.kind==='payment'?'payments':'reimbursements';
   const old=(await q(`SELECT * FROM ${table} WHERE id=$1 AND property=$2`,[p.original,property],c))[0];
   assert(old&&Number(old.amount)>0,'Choose a positive, approved transaction');
   const successors=await q(`SELECT id FROM ${table} WHERE corrects=$1 AND amount>0`,[old.id],c);
   assert(!successors.length,'This revision has already been corrected');
   const amount=money(p.amount);
   if(p.kind==='payment'){
     const active=await q('SELECT installment,COALESCE(SUM(amount),0) amount FROM allocations WHERE payment=$1 GROUP BY installment HAVING SUM(amount)>0',[old.id],c);
     // Reverse all dependent allocations, then reverse the payment and post its replacement.
     for(const line of active)await q('INSERT INTO allocations(property,payment,installment,amount) VALUES($1,$2,$3,$4)',[property,old.id,line.installment,-Number(line.amount)],c);
     await q('INSERT INTO payments(property,payer,beneficiary,amount,ref,paid_at,corrects) VALUES($1,$2,$3,$4,$5,$6,$7)',[property,old.payer,old.beneficiary,-Number(old.amount),old.ref,old.paid_at,old.id],c);
     const replacement=(await q('INSERT INTO payments(property,payer,beneficiary,amount,ref,paid_at,corrects) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[property,old.payer,old.beneficiary,amount,p.ref||old.ref,p.paid_at||old.paid_at,old.id],c))[0];
     const lines=p.lines===undefined?active.map((a:any)=>({installment:a.installment,amount:Number(a.amount)/100})):p.lines;
     let used=0;
     for(const line of lines){const n=money(line.amount);used+=n;const inst=(await q('SELECT amount FROM installments WHERE id=$1 AND property=$2',[line.installment,property],c))[0];assert(inst,'Invalid installment');const allocated=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE installment=$1',[line.installment],c))[0].n);assert(allocated+n<=Number(inst.amount),'Replacement over-allocates an installment');await q('INSERT INTO allocations(property,payment,installment,amount) VALUES($1,$2,$3,$4)',[property,replacement.id,line.installment,n],c)}
     assert(used<=amount,'Replacement allocations exceed corrected payment');
     // A lower payment must not leave reimbursements exceeding the outstanding debt.
     if(old.payer!==old.beneficiary){const debt=await pairDebt(c,property,old.beneficiary,old.payer);assert(debt>=0,'Corrected payment would invalidate approved reimbursements')}
   }else{
     await q('INSERT INTO reimbursements(property,debtor,creditor,amount,ref,paid_at,corrects) VALUES($1,$2,$3,$4,$5,$6,$7)',[property,old.debtor,old.creditor,-Number(old.amount),old.ref,old.paid_at,old.id],c);
     const debt=await pairDebt(c,property,old.debtor,old.creditor);
     assert(amount<=debt,'Corrected reimbursement exceeds outstanding debt after reversal');
     await q('INSERT INTO reimbursements(property,debtor,creditor,amount,ref,paid_at,corrects) VALUES($1,$2,$3,$4,$5,$6,$7)',[property,old.debtor,old.creditor,amount,p.ref||old.ref,p.paid_at||old.paid_at,old.id],c);
   }
 }
 else if(type==='allocation_correction'){
   const old=(await q('SELECT a.* FROM allocations a WHERE a.id=$1 AND a.property=$2',[p.original,property],c))[0];
   assert(old&&Number(old.amount)>0,'Select an approved positive allocation');
   const successors=await q('SELECT id FROM allocations WHERE corrects=$1',[old.id],c);
   assert(!successors.length,'This allocation was already corrected');
   const current=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE payment=$1 AND installment=$2',[old.payment,old.installment],c))[0].n);
   assert(current>=Number(old.amount),'Allocation was already offset');
   await q('INSERT INTO allocations(property,payment,installment,amount,corrects) VALUES($1,$2,$3,$4,$5)',[property,old.payment,old.installment,-Number(old.amount),old.id],c);
   for(const line of p.lines||[]){const amount=money(line.amount);const inst=(await q('SELECT amount FROM installments WHERE id=$1 AND property=$2',[line.installment,property],c))[0];assert(inst,'Invalid installment');const allocated=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE installment=$1',[line.installment],c))[0].n);assert(allocated+amount<=Number(inst.amount),'Installment would be over-allocated');await q('INSERT INTO allocations(property,payment,installment,amount) VALUES($1,$2,$3,$4)',[property,old.payment,line.installment,amount],c)}
   const payment=(await q('SELECT amount FROM payments WHERE id=$1',[old.payment],c))[0];const total=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM allocations WHERE payment=$1',[old.payment],c))[0].n);assert(total>=0&&total<=Number(payment.amount),'Payment allocation balance invalid');
 }
 else if(type==='invitation'){const email=String(p.email||'').trim().toLowerCase();assert(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),'Valid email required');const token=crypto.randomBytes(32).toString('hex'),hash=crypto.createHash('sha256').update(token).digest('hex');const existing=(await q("SELECT id FROM users WHERE lower(email)=lower($1) AND status='active'",[email],c))[0];await q("INSERT INTO invitations(property,email,token_hash,status,expires_at) VALUES($1,$2,$3,$4,now()+interval '7 days')",[property,email,hash,existing?'invited':'awaiting_platform_admin'],c);return {inviteEmail:email,token}}
 else fail('Unknown request type');return {};
}
async function pairDebt(c:any,p:string,d:string,cr:string){const advances=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE property=$1 AND payer=$2 AND beneficiary=$3',[p,cr,d],c))[0].n);const repaid=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM reimbursements WHERE property=$1 AND debtor=$2 AND creditor=$3',[p,d,cr],c))[0].n);return advances-repaid}
async function main(){const app=await NestFactory.create(Root,{cors:true});const e=app.getHttpAdapter().getInstance();e.use(require('express').json({limit:'2mb'}));
 const route=(method:string,url:string,handler:any,secure=true)=>e[method](url,...(secure?[auth]:[]),async(req:any,res:any)=>{try{res.json(await handler(req))}catch(err:any){res.status(400).json({error:err.message||'Request failed'})}});
 const googleClientId=process.env.GOOGLE_CLIENT_ID||'';
 const googleRedirectUri=process.env.GOOGLE_REDIRECT_URI||'http://localhost:3000/auth/callback';
 const google=new OAuth2Client(googleClientId,process.env.GOOGLE_CLIENT_SECRET||undefined,googleRedirectUri);
 const adminEmails=()=>String(process.env.COOWN_BOOTSTRAP_ADMIN_EMAILS||'coownprop@gmail.com').split(',').map(x=>x.trim().toLowerCase()).filter(Boolean);
 const completeGoogleSignIn=async(c:any,payload:any,invitationToken:string|null)=>{
   assert(payload,'Invalid Google identity');
   assert(payload.email_verified===true,'Google email must be verified');
   assert(payload.iss==='accounts.google.com'||payload.iss==='https://accounts.google.com','Invalid Google issuer');
   const email=String(payload.email||'').toLowerCase(),sub=String(payload.sub||'');
   assert(email&&sub,'Google identity is missing email or subject');
   let identity=(await q("SELECT u.* FROM user_identities i JOIN users u ON u.id=i.user_id WHERE i.provider='google' AND i.provider_subject=$1",[sub],c))[0];
   let invitation:any;
   if(invitationToken){
     const invitationHash=crypto.createHash('sha256').update(invitationToken).digest('hex');
     invitation=(await q("SELECT * FROM user_invitations WHERE token_hash=$1 AND status='pending' AND expires_at>now() FOR UPDATE",[invitationHash],c))[0];
     assert(invitation,'Invitation invalid or expired');
     assert(invitation.email.toLowerCase()===email,'Sign in using the invited Google email');
   }
   if(!identity){
     if(!invitation)invitation=(await q("SELECT * FROM user_invitations WHERE lower(email)=$1 AND status='pending' AND expires_at>now() FOR UPDATE",[email],c))[0];
     identity=(await q('SELECT * FROM users WHERE email=$1',[email],c))[0];
     assert(identity&&(identity.status==='active'||invitation||adminEmails().includes(email)),'This Google account is not authorized');
     if(identity.status==='suspended')fail('Account suspended');
     if(identity.status==='pending'){
       await q("UPDATE users SET name=$2,status='active',updated_at=now() WHERE id=$1",[identity.id,String(payload.name||identity.name)],c);
       identity.status='active';identity.name=String(payload.name||identity.name);
     }
     await q("INSERT INTO user_identities(user_id,provider,provider_subject,verified_email) VALUES($1,'google',$2,$3) ON CONFLICT (provider,provider_subject) DO NOTHING",[identity.id,sub,email],c);
   }
   if(invitation){
     assert(invitation.email.toLowerCase()===email,'Sign in using the invited Google email');
     await q("UPDATE user_invitations SET status='accepted',accepted_at=now() WHERE id=$1",[invitation.id],c);
     await q("INSERT INTO platform_roles(user_id,role,granted_by) VALUES($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET role=EXCLUDED.role,granted_by=EXCLUDED.granted_by,granted_at=now()",[identity.id,invitation.role,invitation.invited_by],c);
   }
   assert(identity.status==='active','Account suspended');
   const role=(await q('SELECT role FROM platform_roles WHERE user_id=$1',[identity.id],c))[0]?.role||'Member';
   const jti=crypto.randomUUID();
   const token=jwt.sign({id:identity.id},secret,{expiresIn:'12h',jwtid:jti});
   await q("INSERT INTO user_sessions(id,user_id,expires_at) VALUES($1,$2,now()+interval '12 hours')",[jti,identity.id],c);
   return {token,user:{id:identity.id,name:identity.name,email:identity.email,status:identity.status,platform_role:role}};
 };
 await tx(async c=>{
   for(const email of adminEmails()){
     const existing=(await q('SELECT id FROM users WHERE email=$1',[email],c))[0];
     let user:any=existing||(await q("INSERT INTO users(name,email,status) VALUES($1,$2,'pending') RETURNING id",[email.split('@')[0],email],c))[0];
     await q("INSERT INTO platform_roles(user_id,role,granted_by) VALUES($1,'Platform Admin',NULL) ON CONFLICT (user_id) DO NOTHING",[user.id],c);
   }
 });
 const requireAdmin=async(c:any,u:string)=>{const role=(await q('SELECT role FROM platform_roles WHERE user_id=$1',[u],c))[0];assert(role?.role==='Platform Admin','Platform Admin access required')};
 const activeAdminCount=async(c:any)=>Number((await q("SELECT COUNT(*) n FROM users u JOIN platform_roles r ON r.user_id=u.id WHERE u.status='active' AND r.role='Platform Admin'",[],c))[0].n);
 route('get','/auth/config',async()=>({google_client_id:googleClientId,google_redirect_uri:googleRedirectUri,google_oauth_ready:Boolean(googleClientId&&process.env.GOOGLE_CLIENT_SECRET)}),false);
 route('post','/auth/google',async(r:any)=>tx(async c=>{
   assert(googleClientId,'Google sign-in is not configured');
   const ticket=await google.verifyIdToken({idToken:String(r.body.credential||r.body.id_token||''),audience:googleClientId});
   return completeGoogleSignIn(c,ticket.getPayload(),r.body.invitation_token?String(r.body.invitation_token):null);
 }),false);
 route('post','/auth/google/code',async(r:any)=>tx(async c=>{
   assert(googleClientId&&process.env.GOOGLE_CLIENT_SECRET,'Google OAuth code flow is not configured; set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET');
   assert(String(r.body.redirect_uri||'')===googleRedirectUri,'Google redirect URI does not match server configuration');
   const code=String(r.body.code||'');assert(code.length>0&&code.length<4096,'Google authorization code is required');
   const codeVerifier=String(r.body.code_verifier||'');
   assert(/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier),'Valid OAuth PKCE verifier is required');
   const {tokens}=await google.getToken({code,codeVerifier,redirect_uri:googleRedirectUri});
   const idToken=String(tokens.id_token||'');
   assert(idToken,'Google did not return a verified identity token');
   const ticket=await google.verifyIdToken({idToken,audience:googleClientId});
   return completeGoogleSignIn(c,ticket.getPayload(),r.body.invitation_token?String(r.body.invitation_token):null);
 }),false);
 route('post','/auth/logout',async(r:any)=>{await q('UPDATE user_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',[r.sessionId,r.user]);return {ok:true}});
 route('get','/auth/me',async(r:any)=>{const user=(await q('SELECT id,name,email,status FROM users WHERE id=$1',[r.user]))[0];const role=(await q('SELECT role FROM platform_roles WHERE user_id=$1',[r.user]))[0]?.role||'Member';const properties=await q("SELECT p.id,p.name,p.location,p.currency FROM properties p JOIN owners o ON o.property=p.id AND o.user_id=$1 AND o.status='active'",[r.user]);return {identity:user,platform_role:role,properties}});
 route('get','/me',async(r:any)=>{const user=(await q('SELECT id,name,email,status FROM users WHERE id=$1',[r.user]))[0];const role=(await q('SELECT role FROM platform_roles WHERE user_id=$1',[r.user]))[0]?.role||'Member';return {...user,platform_role:role}});
 route('get','/users',async(r:any)=>q("SELECT DISTINCT u.id,u.name,u.email,u.status FROM users u JOIN owners o1 ON o1.user_id=u.id JOIN owners o2 ON o2.property=o1.property WHERE o2.user_id=$1 AND u.status='active' ORDER BY u.name",[r.user]));
 route('get','/users/eligible-owners',async()=>q("SELECT id,name,email FROM users WHERE status='active' ORDER BY name,email"));
 route('get','/properties',async(r:any)=>q("SELECT p.* FROM properties p JOIN owners o ON o.property=p.id WHERE o.user_id=$1 AND o.status='active' ORDER BY p.created_at DESC",[r.user]));
 route('post','/properties',async(r:any)=>tx(async c=>{const b=r.body;assert(['EUR','USD','INR','AED'].includes(b.currency),'Unsupported currency');assert(Array.isArray(b.owners)&&b.owners.length>=1,'At least one owner required');assert(b.owners.some((x:any)=>x.user_id===r.user),'Creator must be owner');assert(b.owners.reduce((s:number,x:any)=>s+Number(x.bps),0)===10000,'Shares must total 100%');if(b.owners.length===1)assert(Number(b.owners[0].bps)===10000,'Sole owner must hold 100%');for(const x of b.owners){const active=(await q("SELECT id FROM users WHERE id=$1 AND status='active'",[x.user_id],c))[0];assert(active,'Every owner must be an active member')};const quorum=b.owners.length===1?1:Math.max(1,Math.min(b.owners.length-1,Number(b.quorum)||1));const p=(await q('INSERT INTO properties(name,location,value,currency,created_by,quorum) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[b.name,b.location,money(b.value),b.currency,r.user,quorum],c))[0];for(const x of b.owners)await q("INSERT INTO owners(property,user_id,bps,status) VALUES($1,$2,$3,'active')",[p.id,x.user_id,x.bps],c);for(const x of b.owners)await q("INSERT INTO property_memberships(property_id,user_id,status) VALUES($1,$2,'active') ON CONFLICT DO NOTHING",[p.id,x.user_id],c);await q('INSERT INTO ownership_versions(property,shares,effective_from) VALUES($1,$2,now())',[p.id,JSON.stringify(b.owners)],c);await audit(c,p.id,r.user,'property.created',b);return p}));
 route('get','/admin/users',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);return q("SELECT u.id,u.name,u.email,u.status,u.created_at,r.role,granted_by,r.granted_at FROM users u LEFT JOIN platform_roles r ON r.user_id=u.id ORDER BY u.created_at DESC",[],c)}));
 route('post','/admin/users/:id/promote',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);const target=(await q("SELECT id,status FROM users WHERE id=$1",[r.params.id],c))[0];assert(target&&target.status==='active','Only active members can be promoted');await q("INSERT INTO platform_roles(user_id,role,granted_by,granted_at) VALUES($1,'Platform Admin',$2,now()) ON CONFLICT (user_id) DO UPDATE SET role='Platform Admin',granted_by=$2,granted_at=now()",[target.id,r.user],c);await q("INSERT INTO audit(property,actor,event,detail) VALUES(NULL,$1,'platform.admin.promoted',$2)",[r.user,JSON.stringify({target:target.id})],c);return {ok:true}}));
 route('post','/admin/users/:id/demote',async(r:any)=>tx(async c=>{await q("SELECT pg_advisory_xact_lock(hashtext('platform-admins'))",[],c);await requireAdmin(c,r.user);assert(r.params.id!==r.user,'Use another admin to change this role');const target=(await q("SELECT u.id,u.status,r.role FROM users u JOIN platform_roles r ON r.user_id=u.id WHERE u.id=$1",[r.params.id],c))[0];assert(target&&target.role==='Platform Admin','Target is not a Platform Admin');if(await activeAdminCount(c)<=1)fail('Cannot demote the last active Platform Admin');await q("UPDATE platform_roles SET role='Member',granted_by=$2,granted_at=now() WHERE user_id=$1",[target.id,r.user],c);await q("INSERT INTO audit(property,actor,event,detail) VALUES(NULL,$1,'platform.admin.demoted',$2)",[r.user,JSON.stringify({target:target.id})],c);return {ok:true}}));
 route('post','/admin/users/:id/suspend',async(r:any)=>tx(async c=>{await q("SELECT pg_advisory_xact_lock(hashtext('platform-admins'))",[],c);await requireAdmin(c,r.user);assert(r.params.id!==r.user,'Cannot suspend your own account');const target=(await q("SELECT u.id,u.status,r.role FROM users u LEFT JOIN platform_roles r ON r.user_id=u.id WHERE u.id=$1",[r.params.id],c))[0];assert(target&&target.status==='active','Target is not active');if(target.role==='Platform Admin'&&await activeAdminCount(c)<=1)fail('Cannot suspend the last active Platform Admin');await q("UPDATE users SET status='suspended',updated_at=now() WHERE id=$1",[target.id],c);await q("INSERT INTO audit(property,actor,event,detail) VALUES(NULL,$1,'platform.user.suspended',$2)",[r.user,JSON.stringify({target:target.id})],c);return {ok:true}}));
 route('post','/admin/users/:id/reactivate',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);const target=(await q('SELECT id,status FROM users WHERE id=$1',[r.params.id],c))[0];assert(target&&target.status==='suspended','Target is not suspended');await q("UPDATE users SET status='active',updated_at=now() WHERE id=$1",[target.id],c);await q("INSERT INTO audit(property,actor,event,detail) VALUES(NULL,$1,'platform.user.reactivated',$2)",[r.user,JSON.stringify({target:target.id})],c);return {ok:true}}));
 route('post','/admin/invitations',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);const email=String(r.body.email||'').trim().toLowerCase();assert(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),'Valid email required');const role=r.body.role==='Platform Admin'?'Platform Admin':'Member';await q("UPDATE user_invitations SET status='revoked',revoked_at=now() WHERE lower(email)=lower($1) AND status='pending'",[email],c);let invited=(await q('SELECT id FROM users WHERE lower(email)=lower($1)',[email],c))[0];if(!invited)invited=(await q("INSERT INTO users(name,email,status) VALUES($1,$2,'pending') RETURNING id",[email.split('@')[0],email],c))[0];else assert((await q("SELECT status FROM users WHERE id=$1",[invited.id],c))[0].status!=='suspended','Suspended account cannot be invited');const token=crypto.randomBytes(32).toString('hex'),hash=crypto.createHash('sha256').update(token).digest('hex');const inv=(await q("INSERT INTO user_invitations(email,token_hash,invited_by,property_id,role,status,expires_at) VALUES($1,$2,$3,$4,$5,'pending',now()+interval '7 days') RETURNING *",[email,hash,r.user,r.body.property_id||null,role],c))[0];await mail(email,role==='Platform Admin'?'CoOwn Platform Admin invitation':'CoOwn invitation',`${process.env.PUBLIC_URL}/?platform_invite=${token}`).catch(console.error);await q("INSERT INTO audit(property,actor,event,detail) VALUES($1,$2,'platform.invitation.created',$3)",[r.body.property_id||null,r.user,JSON.stringify({invitation:inv.id,email,role})],c);return inv}));
 route('get','/admin/invitations',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);return q('SELECT id,email,role,status,expires_at,accepted_at,revoked_at,created_at FROM user_invitations ORDER BY created_at DESC',[],c)}));
 route('get','/admin/property-invitations',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);return q("SELECT i.id,i.email,i.property,i.status,i.expires_at,p.name property_name FROM invitations i JOIN properties p ON p.id=i.property WHERE i.status='awaiting_platform_admin' ORDER BY i.created_at DESC",[],c)}));
 route('post','/admin/property-invitations/:id/authorize',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);const invitation=(await q("SELECT * FROM invitations WHERE id=$1 AND status='awaiting_platform_admin' AND expires_at>now() FOR UPDATE",[r.params.id],c))[0];assert(invitation,'Property invitation is unavailable');let user=(await q('SELECT id,status FROM users WHERE lower(email)=lower($1)',[invitation.email],c))[0];if(user?.status==='suspended')fail('Suspended account cannot be invited');if(!user)user=(await q("INSERT INTO users(name,email,status) VALUES($1,$2,'pending') RETURNING id,status",[invitation.email.split('@')[0],invitation.email],c))[0];await q("UPDATE invitations SET status='invited' WHERE id=$1",[invitation.id],c);if(user.status!=='active'){await q("UPDATE user_invitations SET status='revoked',revoked_at=now() WHERE lower(email)=lower($1) AND status='pending'",[invitation.email],c);const token=crypto.randomBytes(32).toString('hex'),hash=crypto.createHash('sha256').update(token).digest('hex');await q("INSERT INTO user_invitations(email,token_hash,invited_by,property_id,role,status,expires_at) VALUES($1,$2,$3,$4,'Member','pending',now()+interval '7 days')",[invitation.email,hash,r.user,invitation.property],c);await mail(invitation.email,'CoOwn platform invitation',`${process.env.PUBLIC_URL}/?platform_invite=${token}`).catch(console.error)}await q("INSERT INTO audit(property,actor,event,detail) VALUES($1,$2,'property.invitation.platform_authorized',$3)",[invitation.property,r.user,JSON.stringify({invitation:invitation.id,email:invitation.email})],c);return {ok:true}}));
 route('post','/admin/invitations/:id/revoke',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);await q("UPDATE user_invitations SET status='revoked',revoked_at=now() WHERE id=$1 AND status='pending'",[r.params.id],c);return {ok:true}}));
 route('post','/admin/invitations/:id/resend',async(r:any)=>tx(async c=>{await requireAdmin(c,r.user);const old=(await q("SELECT * FROM user_invitations WHERE id=$1",[r.params.id],c))[0];assert(old,'Invitation not found');await q("UPDATE user_invitations SET status='revoked',revoked_at=now() WHERE id=$1",[old.id],c);const token=crypto.randomBytes(32).toString('hex'),hash=crypto.createHash('sha256').update(token).digest('hex');const inv=(await q("INSERT INTO user_invitations(email,token_hash,invited_by,property_id,role,status,expires_at) VALUES($1,$2,$3,$4,$5,'pending',now()+interval '7 days') RETURNING *",[old.email,hash,r.user,old.property_id,old.role],c))[0];await mail(old.email,'CoOwn invitation',`${process.env.PUBLIC_URL}/?platform_invite=${token}`).catch(console.error);return inv}));
 route('get','/properties/:id',async(r:any)=>{await member(db,r.params.id,r.user);const id=r.params.id;const property=(await q('SELECT * FROM properties WHERE id=$1',[id]))[0];const owners=await q('SELECT o.*,u.name,u.email FROM owners o JOIN users u ON u.id=o.user_id WHERE property=$1 ORDER BY u.name',[id]);const installments=await q('SELECT i.*,COALESCE((SELECT SUM(a.amount) FROM allocations a WHERE a.installment=i.id),0) allocated FROM installments i WHERE property=$1 ORDER BY due',[id]);const obligations=await q('SELECT ob.*,i.due,i.label,i.property,u.name FROM obligations ob JOIN installments i ON i.id=ob.installment JOIN users u ON u.id=ob.user_id WHERE i.property=$1',[id]);const payments=await q('SELECT p.*,a.name payer_name,b.name beneficiary_name,COALESCE((SELECT SUM(amount) FROM allocations WHERE payment=p.id),0) allocated FROM payments p JOIN users a ON a.id=p.payer JOIN users b ON b.id=p.beneficiary WHERE p.property=$1 ORDER BY p.created_at DESC',[id]);const allocations=await q('SELECT a.*,i.label FROM allocations a JOIN installments i ON i.id=a.installment WHERE i.property=$1 ORDER BY a.created_at DESC',[id]);const reimbursements=await q('SELECT * FROM reimbursements WHERE property=$1 ORDER BY created_at DESC',[id]);const requests=await q('SELECT r.*,u.name submitter_name,(SELECT count(*) FROM votes WHERE request=r.id AND decision=\'approve\') approvals FROM requests r JOIN users u ON u.id=r.submitter WHERE property=$1 ORDER BY r.created_at DESC',[id]);const invitations=await q('SELECT id,email,status,expires_at FROM invitations WHERE property=$1 ORDER BY created_at DESC',[id]);const audits=await q('SELECT a.*,u.name actor_name FROM audit a LEFT JOIN users u ON u.id=a.actor WHERE property=$1 ORDER BY a.id DESC LIMIT 150',[id]);const reminders=await q('SELECT rm.*,u.name FROM reminders rm JOIN installments i ON i.id=rm.installment JOIN users u ON u.id=rm.user_id WHERE i.property=$1 ORDER BY rm.day DESC',[id]);return {property,owners,installments,obligations,payments,allocations,reimbursements,requests,invitations,audits,reminders}});

 route('get','/properties/:id/report',async(r:any)=>{const id=r.params.id;await member(db,id,r.user);const from=String(r.query.from||'0001-01-01'),to=String(r.query.to||'9999-12-31'),asof=String(r.query.asof||to),person=String(r.query.person||'');assert(/^\d{4}-\d{2}-\d{2}$/.test(from)&&/^\d{4}-\d{2}-\d{2}$/.test(to)&&/^\d{4}-\d{2}-\d{2}$/.test(asof),'Use ISO dates');assert(from<=to,'Invalid date range');const members=await q('SELECT o.user_id,u.name,o.bps FROM owners o JOIN users u ON u.id=o.user_id WHERE o.property=$1 AND ($2=\'\' OR o.user_id::text=$2)',[id,person]);const result=[];for(const m of members){const [paid,credited,allocated,scheduled,advances,repaid,received]=await Promise.all([q('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE property=$1 AND payer=$2 AND paid_at BETWEEN $3 AND $4',[id,m.user_id,from,to]),q('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE property=$1 AND beneficiary=$2 AND paid_at BETWEEN $3 AND $4',[id,m.user_id,from,to]),q('SELECT COALESCE(SUM(a.amount),0) n FROM allocations a JOIN payments p ON p.id=a.payment WHERE a.property=$1 AND p.beneficiary=$2 AND a.created_at::date<=$3',[id,m.user_id,asof]),q('SELECT COALESCE(SUM(o.amount),0) n FROM obligations o JOIN installments i ON i.id=o.installment WHERE i.property=$1 AND o.user_id=$2 AND i.created_at::date<=$3',[id,m.user_id,asof]),q('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE property=$1 AND payer=$2 AND beneficiary<>$2 AND paid_at<=$3',[id,m.user_id,asof]),q('SELECT COALESCE(SUM(amount),0) n FROM reimbursements WHERE property=$1 AND debtor=$2 AND paid_at<=$3',[id,m.user_id,asof]),q('SELECT COALESCE(SUM(amount),0) n FROM reimbursements WHERE property=$1 AND creditor=$2 AND paid_at<=$3',[id,m.user_id,asof])]);const covered=Number((await q('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE property=$1 AND beneficiary=$2 AND payer<>$2 AND paid_at<=$3',[id,m.user_id,asof]))[0].n);result.push({user_id:m.user_id,name:m.name,ownership_bps:m.bps,period_paid:Number(paid[0].n),period_credited:Number(credited[0].n),scheduled:Number(scheduled[0].n),allocated:Number(allocated[0].n),remaining:Number(scheduled[0].n)-Number(allocated[0].n),net_advance:Number(advances[0].n)-covered+Number(repaid[0].n)-Number(received[0].n)})}return {from,to,asof,rows:result}});
 route('post','/properties/:id/requests',async(r:any)=>tx(async c=>{
   const id=r.params.id;await member(c,id,r.user);const b=r.body;
   assert(['payment','allocation','allocation_correction','reimbursement','correction','installment','installment_correction','ownership','invitation'].includes(b.type),'Invalid request');
   const owners=await q("SELECT user_id FROM owners WHERE property=$1 AND status='active'",[id],c);
   const key=String(r.headers['idempotency-key']||'');assert(key.length>=8&&key.length<=120,'Idempotency-Key header required');
   const fingerprint=crypto.createHash('sha256').update(JSON.stringify({id,type:b.type,payload:b.payload})).digest('hex');
   const prior=await q('SELECT * FROM operation_keys WHERE actor=$1 AND key=$2',[r.user,key],c);
   if(prior.length){assert(prior[0].fingerprint===fingerprint,'Idempotency key reused for a different request');return prior[0].response}
   if(owners.length===1&&['payment','allocation','allocation_correction','reimbursement','correction','installment','installment_correction'].includes(b.type)){
     const result=(await q("INSERT INTO requests(property,type,payload,submitter,eligible,required,status,resolved_at) VALUES($1,$2,$3,$4,'{}',1,'applied',now()) RETURNING *",[id,b.type,JSON.stringify(b.payload),r.user],c))[0];
     try{await c.query('SAVEPOINT direct_posting');const posted=await apply(c,result);await c.query('RELEASE SAVEPOINT direct_posting');await audit(c,id,r.user,'direct_posting.applied',{request:result.id,type:b.type,...(b.type==='installment_correction'?{change:posted}:{})});await q('INSERT INTO operation_keys(actor,key,fingerprint,response) VALUES($1,$2,$3,$4)',[r.user,key,fingerprint,JSON.stringify(posted)],c);return {...posted,status:'applied'}}catch(err:any){await c.query('ROLLBACK TO SAVEPOINT direct_posting');fail(err.message)}
   }
   const eligible=owners.map((o:any)=>o.user_id).filter((u:string)=>u!==r.user);
   if(!eligible.length)assert(b.type==='ownership'||b.type==='invitation','Independent reviewer required');
   const prop=(await q('SELECT quorum FROM properties WHERE id=$1',[id],c))[0];
   const required=['ownership'].includes(b.type)?eligible.length:Math.min(eligible.length,prop.quorum);
   const result=(await q("INSERT INTO requests(property,type,payload,submitter,eligible,required,status) VALUES($1,$2,$3,$4,$5,$6,'pending') RETURNING *",[id,b.type,JSON.stringify(b.payload),r.user,eligible,required],c))[0];
   await audit(c,id,r.user,'request.submitted',{request:result.id,type:b.type});await q('INSERT INTO operation_keys(actor,key,fingerprint,response) VALUES($1,$2,$3,$4)',[r.user,key,fingerprint,JSON.stringify(result)],c);return result
 }));
 route('post','/requests/:id/vote',async(r:any)=>tx(async c=>{const lookup=(await q('SELECT property FROM requests WHERE id=$1',[r.params.id],c))[0];assert(lookup,'Request not found');await q('SELECT pg_advisory_xact_lock(hashtext($1))',[lookup.property],c);const request=(await q('SELECT * FROM requests WHERE id=$1 FOR UPDATE',[r.params.id],c))[0];assert(request&&request.status==='pending','Request no longer pending');await member(c,request.property,r.user);assert(request.submitter!==r.user&&request.eligible.includes(r.user),'Not an eligible reviewer');assert(['approve','reject'].includes(r.body.decision),'Invalid decision');await q('INSERT INTO votes(request,reviewer,decision,reason) VALUES($1,$2,$3,$4)',[request.id,r.user,r.body.decision,r.body.reason||''],c);let status='pending',result:any={};if(r.body.decision==='reject')status='rejected';else{const count=Number((await q('SELECT COUNT(*) n FROM votes WHERE request=$1 AND decision=\'approve\'',[request.id],c))[0].n);if(count>=request.required){try{await c.query('SAVEPOINT posting');result=await apply(c,request);await c.query('RELEASE SAVEPOINT posting');status='applied'}catch(err:any){await c.query('ROLLBACK TO SAVEPOINT posting');status='blocked';result={reason:err.message}}}}if(status!=='pending')await q('UPDATE requests SET status=$2,reason=$3,resolved_at=now() WHERE id=$1',[request.id,status,result.reason||null],c);await audit(c,request.property,r.user,'request.'+status,{request:request.id,decision:r.body.decision,...(request.type==='installment_correction'&&status==='applied'?{change:result}:{})});if(result.inviteEmail)mail(result.inviteEmail,'CoOwn invitation',`${process.env.PUBLIC_URL}/?invite=${result.token}`).catch(console.error);return {status,...result}}));
 route('post','/invitations/accept',async(r:any)=>tx(async c=>{const hash=crypto.createHash('sha256').update(String(r.body.token)).digest('hex');const inv=(await q('SELECT * FROM invitations WHERE token_hash=$1 FOR UPDATE',[hash],c))[0];assert(inv&&inv.status==='invited'&&new Date(inv.expires_at)>new Date(),'Invitation invalid or expired');const user=(await q('SELECT email FROM users WHERE id=$1',[r.user],c))[0];assert(user.email===inv.email,'Sign in using invited email');const existing=await q('SELECT * FROM owners WHERE property=$1 AND user_id=$2',[inv.property,r.user],c);if(!existing.length)await q('INSERT INTO owners VALUES($1,$2,0)',[inv.property,r.user],c);await q('UPDATE invitations SET status=\'accepted\',accepted_by=$2 WHERE id=$1',[inv.id,r.user],c);await audit(c,inv.property,r.user,'invitation.accepted',{id:inv.id});return {ok:true}}));
 const storage=multer({dest:uploadDir,limits:{fileSize:10*1024*1024},fileFilter:(_r:any,f:any,cb:any)=>cb(null,['application/pdf','image/png','image/jpeg'].includes(f.mimetype))});e.post('/properties/:id/proofs',auth,storage.single('file'),async(req:any,res:any)=>{try{await member(db,req.params.id,req.user);assert(req.file,'PDF, PNG or JPEG required');const payment=req.body.payment||null;if(payment){const match=await q('SELECT id FROM payments WHERE id=$1 AND property=$2',[payment,req.params.id]);assert(match.length,'Payment does not belong to property')}const rows=await q('INSERT INTO proofs(property,owner,name,mime,path,payment) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,name,payment',[req.params.id,req.user,req.file.originalname,req.file.mimetype,req.file.path,payment]);res.json(rows[0])}catch(err:any){if(req.file)fs.unlinkSync(req.file.path);res.status(400).json({error:err.message})}});
 e.get('/proofs/:id',auth,async(req:any,res:any)=>{const proof=(await q('SELECT * FROM proofs WHERE id=$1',[req.params.id]))[0];if(!proof)return res.sendStatus(404);try{await member(db,proof.property,req.user);res.download(proof.path,path.basename(proof.name))}catch{return res.sendStatus(403)}});
 route('get','/properties/:id/proofs',async(r:any)=>{await member(db,r.params.id,r.user);return q('SELECT id,name,mime,payment,created_at FROM proofs WHERE property=$1',[r.params.id])});
 async function reminders(){const rows=await q(`SELECT i.id installment,i.label,i.due,i.amount,p.name property,p.currency,ob.user_id,u.email,u.name,ob.amount obligation,COALESCE((SELECT SUM(a.amount) FROM allocations a JOIN payments pay ON pay.id=a.payment WHERE a.installment=i.id AND pay.beneficiary=o.user_id),0) allocated FROM installments i JOIN properties p ON p.id=i.property JOIN obligations ob ON ob.installment=i.id JOIN users u ON u.id=ob.user_id WHERE i.due BETWEEN CURRENT_DATE AND CURRENT_DATE+7`);for(const x of rows){const remaining=Number(x.obligation)-Number(x.allocated);if(remaining<=0)continue;const day=new Date().toISOString().slice(0,10);await q('INSERT INTO reminders(installment,user_id,day) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[x.installment,x.user_id,day]);const reminder=(await q('SELECT * FROM reminders WHERE installment=$1 AND user_id=$2 AND day=$3',[x.installment,x.user_id,day]))[0];if(reminder.status==='sent'||reminder.attempts>=3)continue;try{await mail(x.email,`CoOwn installment reminder: ${x.property}`,`${x.name}, your outstanding scheduled share for ${x.label} due ${String(x.due).slice(0,10)} is ${(remaining/100).toFixed(2)} ${x.currency}.`);await q('UPDATE reminders SET status=\'sent\',attempts=attempts+1,sent_at=now() WHERE id=$1',[reminder.id])}catch{await q('UPDATE reminders SET status=\'failed\',attempts=attempts+1 WHERE id=$1',[reminder.id])}}}
 setInterval(()=>reminders().catch(console.error),3600000);setTimeout(()=>reminders().catch(console.error),15000);
 await app.listen(3001,'0.0.0.0');console.log('CoOwn API listening on 3001')}
main().catch(e=>{console.error(e);process.exit(1)});
