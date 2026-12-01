import assert from 'node:assert/strict';import fs from 'node:fs';import {convexTest} from 'convex-test';import {anyApi} from 'convex/server';import schema from '../convex/schema';import {betterAuthIssuer} from '../convex/lib/authIdentity';import {toPortableQueryCtx} from '../convex/lib/portable';import {profile,overview} from '../shared/functions/personHistory';
const api:any=anyApi;const t=convexTest(schema,{'./_generated/api.js':()=>import('../convex/_generated/api.js'),'./_generated/server.js':()=>import('../convex/_generated/server.js'),'./personHistory.js':()=>import('../convex/personHistory'),'./directors.js':()=>import('../convex/directors')} as any);const issuer=betterAuthIssuer();
const ids=await t.run(async ctx=>{const societyId=await ctx.db.insert('societies',{name:'Fictional person schema fixture',isCharity:false,isMemberFunded:false,updatedAt:Date.now()});const ownerId=await ctx.db.insert('users',{societyId,email:'owner@example.invalid',displayName:'Fictional Owner',role:'Owner',status:'Active',authSubject:'person-owner',authIssuer:issuer,authProvider:'better-auth',createdAtISO:'2026-01-01T00:00:00Z'});await ctx.db.insert('users',{societyId,email:'member@example.invalid',displayName:'Fictional Member',role:'Member',status:'Active',authSubject:'person-member',authIssuer:issuer,authProvider:'better-auth',createdAtISO:'2026-01-01T00:00:00Z'});const meetingId=await ctx.db.insert('meetings',{societyId,title:'Fictional meeting',scheduledAt:'2020-06-15',electronic:false,type:'Board',status:'Held',attendeeIds:[]});const documentId=await ctx.db.insert('documents',{societyId,title:'Private fictional source',category:'Other',createdAtISO:'2020-06-15',flaggedForDeletion:false,tags:[]});const minuteId=await ctx.db.insert('minutes',{societyId,meetingId,heldAt:'2020-06-15',attendees:['Alex Example'],absent:[],quorumMet:false,discussion:'Immutable fictional wording',decisions:[],actionItems:[],approvedAt:'2020-07-01',sourceDocumentIds:[documentId]});return {societyId,ownerId,meetingId,minuteId,documentId};});
const owner=t.withIdentity({subject:'person-owner',issuer}),member=t.withIdentity({subject:'person-member',issuer});const source={sourceUrl:'https://example.invalid/people',sourceReference:'Fictional schema regression fixture',reviewStatus:'verified'};
const personId=await owner.mutation(api.personHistory.createContact,{societyId:ids.societyId,fullName:'Alex Example',sourceKey:'fixture'});
const occurrenceId=await owner.mutation(api.personHistory.observe,{societyId:ids.societyId,observation:{occurrenceKey:'fictional-attendance',recordTable:'minutes',recordId:ids.minuteId,personName:'Alex Example',context:'Fictional attendance',observedDate:'2020-06-15',meetingId:ids.meetingId,documentId:ids.documentId,personId,...source}});
await owner.mutation(api.personHistory.reviewMatch,{societyId:ids.societyId,occurrenceId,personId,status:'verified',rationale:'Fictional source deliberately matched',source});
const eventId=await owner.mutation(api.personHistory.addEvent,{societyId:ids.societyId,personId,event:{eventKey:'fictional-observation',kind:'observation',scope:'Meeting',effectiveDate:'2020-06-15',transition:'observed',title:'Fictional observed note',sourceOccurrenceId:occurrenceId,documentId:ids.documentId,meetingId:ids.meetingId,...source}});
await owner.mutation(api.personHistory.addContactPoint,{societyId:ids.societyId,personId,point:{pointKey:'fixture-email',kind:'email',value:'alex@example.invalid',observedDate:'2020-06',sourceOccurrenceId:occurrenceId,...source}});
let p=await owner.query(api.personHistory.profile,{societyId:ids.societyId,personId,asOf:'2020-06-15'});assert.equal(p.occurrences.length,1);assert.equal(p.events.length,1);assert.equal(p.contactPoints.length,1);
const limited=await member.query(api.personHistory.profile,{societyId:ids.societyId,personId});assert.equal(limited.occurrences.length,0);assert.equal(limited.events.length,0);assert.equal(limited.contactPoints.length,0);await assert.rejects(()=>member.mutation(api.personHistory.reviewMatch,{societyId:ids.societyId,occurrenceId,personId,status:'verified',rationale:'Unauthorized',source}),/Permission/);
await t.run(async native=>{const ctx=await toPortableQueryCtx(native);ctx.principal={kind:'service',runtime:'test',assurance:'trusted-internal',subject:'members-only',societyId:ids.societyId,actorUserId:ids.ownerId,scopes:['members:read']};const filtered=await profile(ctx,{societyId:ids.societyId,personId});assert.equal(filtered.occurrences.length,0);assert.equal(filtered.events.length,0);const all=await overview(ctx,{societyId:ids.societyId});assert.equal(all.occurrences.length,0);});
await owner.mutation(api.personHistory.reviewMatch,{societyId:ids.societyId,occurrenceId,personId,status:'unresolved',rationale:'New identity uncertainty; preserved review history',source});p=await owner.query(api.personHistory.profile,{societyId:ids.societyId,personId});assert.equal(p.events[0].reviewStatus,'pending');assert.equal(p.events[0].storedReviewStatus,'verified');assert.equal(p.contactPoints[0].reviewStatus,'pending');
await owner.mutation(api.personHistory.reviewEvent,{societyId:ids.societyId,eventId,status:'pending',rationale:'Identity needs review'});
const staged=await owner.mutation(api.personHistory.stageRecord,{societyId:ids.societyId,recordTable:'minutes',recordId:ids.minuteId,sourceUrl:source.sourceUrl,sourceReference:source.sourceReference});assert.equal(staged.length,1);assert.deepEqual(await owner.mutation(api.personHistory.stageRecord,{societyId:ids.societyId,recordTable:'minutes',recordId:ids.minuteId,sourceUrl:source.sourceUrl,sourceReference:source.sourceReference}),staged);
const directorId = await t.run(ctx => ctx.db.insert('directors', {
  societyId: ids.societyId, directoryPersonId: personId, firstName: 'Alex', lastName: 'Example',
  position: 'Vice President', termStart: '2020-06-15', status: 'Active', isBCResident: true, consentOnFile: false,
}));
await owner.mutation(api.directors.update, { id: directorId, patch: { position: 'Director', positionChangeEvidence: { kind: 'correction' } } });
assert.equal((await t.run(ctx => ctx.db.get(directorId)))?.position, 'Director');
const correction = await t.run(async ctx => (await ctx.db.query('personHistoryEvents')
  .withIndex('by_person', q => q.eq('societyId', ids.societyId).eq('personId', personId)).collect())
  .find(event => event.scope === `director:${directorId}`));
assert.equal(correction?.title, 'Position corrected from Vice President to Director');
assert.equal(correction?.reviewStatus, 'pending');
assert.equal(correction?.sourceUrl, undefined);
assert.equal(correction?.sourceReference, 'Director register correction');

await t.run(async ctx => {
  const office = {
    societyId: ids.societyId, roleType: 'officer', status: 'current', fullName: 'Alex Example',
    citizenshipCountries: [], taxResidenceCountries: [], relatedShareholderIds: [], controllingIndividualIds: [],
    sourceDocumentIds: [], sourceExternalIds: [], createdAtISO: '2025-05-01', updatedAtISO: '2025-05-01',
  };
  await ctx.db.insert('roleHolders', {
    ...office, directoryPersonId: personId, officerTitle: 'vice_president', startDate: '2025-05-01', endDate: '2026-01-01',
  });
  await ctx.db.insert('roleHolders', { ...office, officerTitle: 'treasurer' });
  await ctx.db.insert('roleHolders', { ...office, directoryPersonId: personId, status: 'proposed', officerTitle: 'vice_president', officerDisplayTitle: 'Vice-President of Research and Development' });
  await ctx.db.insert('roleHolders', { ...office, directoryPersonId: personId, status: 'needs_review', officerTitle: 'treasurer' });
  await ctx.db.insert('roleHolders', { ...office, directoryPersonId: personId, roleType: 'director', officerTitle: 'president' });
});
const boardOn = async (officerAsOf: string, includeProposedOfficers?: boolean) => (await owner.query(api.directors.list, {
  societyId: ids.societyId, officerAsOf, ...(includeProposedOfficers ? { includeProposedOfficers } : {}),
})).find((director: { _id: string }) => director._id === directorId);
assert.deepEqual((await boardOn('2025-04-30')).officerTitles, []);
assert.deepEqual((await boardOn('2025-05-01')).officerTitles, ['Vice-President']);
assert.deepEqual((await boardOn('2026-01-01')).officerTitles, []);
assert.equal((await boardOn('2026-01-01')).proposedOfficerTitles, undefined);
assert.deepEqual((await boardOn('2026-01-01', true)).proposedOfficerTitles, ['Vice-President of Research and Development']);
assert.equal(await t.run(async ctx=>(await ctx.db.get(ids.minuteId))!.discussion),'Immutable fictional wording');fs.writeFileSync('work/pgair-review/validation/person-history-convex.json',JSON.stringify({passed:true,schema:true,documentAcl:true,serviceScopes:true,sourceIdentityRevocation:true,approvedMinuteOverlayImmutable:true},null,2));console.log('Hosted schema, source ACL, service scopes, review history and immutable minutes overlays passed; no live backend used.');
