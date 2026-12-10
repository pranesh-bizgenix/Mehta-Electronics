import crypto from 'node:crypto';
import {collectionMetadata} from './tally-collection-metadata.js';
import {readRequestIds} from './tally-read-requests.js';
import { markStalledRuns } from './tally-import.js';
import { connectPostgres } from './postgres.js';
import {assertCurrentDatabase} from './database-guard.js';

const requiredFields = ['vouchersXml', 'stockXml', 'balanceSheetXml', 'profitAndLossXml', 'billsReceivableXml', 'billsPayableXml', 'ledgersXml', 'groupsXml'];
const supportedFields = new Set([...requiredFields, 'salesRegisterXml', 'purchaseRegisterXml', 'dayBookReportXml', 'trialBalanceXml', 'cashBankControlXml', 'stockSummaryReportXml',
  'companiesXml','stockGroupsXml','stockCategoriesXml','unitsXml','godownsXml','priceLevelsXml','costCentresXml','voucherTypesXml','salesDocumentsXml','salesOrdersXml','purchaseOrdersXml','logisticsDocumentsXml']);

export function connectorConnectionState(connector, now = Date.now()) {
  if (connector.status === 'revoked' || connector.revoked_at) return 'revoked';
  if (connector.status === 'error') return 'error';
  if (connector.pairing_expires_at) return new Date(connector.pairing_expires_at).getTime() > now ? 'awaiting_pairing' : 'pairing_expired';
  if (!connector.last_seen_at) return 'awaiting_connection';
  if (connector.upload_progress_at && now - new Date(connector.upload_progress_at).getTime() < 3 * 60_000) return 'uploading';
  const seen = connector.heartbeat_at || connector.last_seen_at;
  if (now - new Date(seen).getTime() > 3 * 60_000) return 'offline';
  if (connector.tally_available === false) return 'tally_unavailable';
  if (connector.tally_available === true && !connector.selected_company) return 'awaiting_company';
  return connector.last_sync_at ? 'connected' : 'awaiting_first_sync';
}
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clean = (value, max = 300) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
const sameCompany = (left, right) => clean(left).toLowerCase() === clean(right).toLowerCase();
async function observeSource(sql,body,jobId,sessionId=null) {
  if(body.sourceSystem==null)return;
  if(!['direct_xml','tally_engine','bizgenix'].includes(body.sourceSystem))throw Object.assign(new Error('Invalid source identifier.'),{status:422});
  const retries=Number.isInteger(body.retryCount)&&body.retryCount>=0?body.retryCount:null;
  const next=body.nextSyncAt&&!Number.isNaN(Date.parse(body.nextSyncAt))?new Date(body.nextSyncAt):null;
  await sql`INSERT INTO tally_source_observations(job_id,session_id,source_system,retry_count,next_sync_at) VALUES(${jobId},${sessionId},${body.sourceSystem},${retries},${next})`;
}
const tokenPair = () => ({
  accessToken: crypto.randomBytes(32).toString('base64url'),
  refreshToken: crypto.randomBytes(48).toString('base64url')
});
const tokenTimes = () => ({
  accessExpiresAt: new Date(Date.now() + 15 * 60_000),
  refreshExpiresAt: new Date(Date.now() + 90 * 24 * 60 * 60_000)
});
const invalidRefreshToken = () => {
  const error = new Error('Refresh token is invalid or has expired.');
  error.status = 401;
  return error;
};

export function assembleChunkFields(rows, fieldsToRequire = requiredFields) {
  const byField = new Map();
  for (const row of rows) {
    if (!byField.has(row.field_name)) byField.set(row.field_name, []);
    byField.get(row.field_name).push(row);
  }
  const missing = fieldsToRequire.filter((field) => !byField.has(field));
  if (missing.length) {
    const error = new Error(`Snapshot is incomplete: ${missing.join(', ')}.`);
    error.status = 422;
    throw error;
  }
  const fields = {};
  for (const [field, chunks] of byField) {
    chunks.sort((left, right) => left.sequence - right.sequence);
    if (chunks.some((chunk, index) => chunk.sequence !== index)) {
      const error = new Error(`Snapshot has missing or duplicate chunks for ${field}.`);
      error.status = 422;
      throw error;
    }
    fields[field] = chunks.map((chunk) => chunk.content).join('');
  }
  return fields;
}

export function createConnectorStore(config, {database:providedDatabase} = {}) {
  const sql = providedDatabase ?? (config.databaseUrl ? connectPostgres(config.databaseUrl, { schema: config.databaseSchema, postgresOptions: { max: 3 } }) : null);
  const requireDb = () => { if (!sql) { const error = new Error('PostgreSQL is not configured. Set DATABASE_URL before using the Tally Connector.'); error.status = 503; throw error; } return sql; };

  return {
    async ready() { return providedDatabase ? assertCurrentDatabase(requireDb()) : requireDb().ready(); },
    async close() { if (sql && !providedDatabase) await sql.end({ timeout: 2 }); },
    async health() { await requireDb()`SELECT 1`; return { status: 'ok' }; },
    async setup({ profileName, companyName }) {
      const database = requireDb(); const profile = clean(profileName, 120); const company = clean(companyName);
      if (!profile || !company) { const error = new Error('Connector profile name and exact Tally company name are required.'); error.status = 422; throw error; }
      const id = crypto.randomUUID(); const token = crypto.randomBytes(32).toString('base64url');
      await database`INSERT INTO tally_connectors (id, profile_name, expected_company_name, token_hash)
        VALUES (${id}, ${profile}, ${company}, ${hash(token)})`;
      return { id, profileName: profile, companyName: company, token, orgId: config.tallyConnectorOrgId };
    },
    async createPairingCode({ profileName, companyName, apiBaseUrl }) {
      const database = requireDb(); const profile = clean(profileName, 120); const company = clean(companyName);
      if (!profile || !company) { const error = new Error('Connector profile name and exact Tally company name are required.'); error.status = 422; throw error; }
      let apiUrl;
      try {
        apiUrl = new URL(apiBaseUrl);
        if (!['https:', 'http:'].includes(apiUrl.protocol) || (apiUrl.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(apiUrl.hostname))) throw new Error();
      } catch {
        const error = new Error('A valid HTTPS CRM URL is required for pairing.');
        error.status = 422;
        throw error;
      }
      const id = crypto.randomUUID();
      const pairingCode = `BGX-${String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')}`;
      const expiresAt = new Date(Date.now() + 10 * 60_000);
      const unusedLegacyTokenHash = hash(crypto.randomBytes(32).toString('base64url'));
      const cleanApiUrl = apiUrl.origin;
      await database`INSERT INTO tally_connectors (id, profile_name, expected_company_name, token_hash, pairing_code_hash, pairing_expires_at, api_base_url)
        VALUES (${id}, ${profile}, ${company}, ${unusedLegacyTokenHash}, ${hash(pairingCode)}, ${expiresAt}, ${cleanApiUrl})`;
      return { id, profileName: profile, companyName: company, pairingCode, apiBaseUrl: cleanApiUrl, expiresAt: expiresAt.toISOString() };
    },
    async pair(body) {
      const database = requireDb();
      const code = clean(body.pairingCode, 20).toUpperCase();
      const installationId = clean(body.installationId, 200);
      const machineName = clean(body.machineName, 255) || null;
      const agentVersion = clean(body.agentVersion, 100);
      if (!/^BGX-\d{6}$/.test(code) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId) || !machineName || !agentVersion) {
        const error = new Error('Invalid or expired pairing code.');
        error.status = 401;
        throw error;
      }
      const found = await database`SELECT id,profile_name,api_base_url FROM tally_connectors
        WHERE pairing_code_hash=${hash(code)} AND pairing_expires_at > now() AND status='active' AND revoked_at IS NULL`;
      if (!found.length) {
        const error = new Error('Invalid or expired pairing code.');
        error.status = 401;
        throw error;
      }
      const { accessToken, refreshToken } = tokenPair();
      const { accessExpiresAt, refreshExpiresAt } = tokenTimes();
      const profileName = clean(body.profileName, 120) || found[0].profile_name;
      const paired = await database.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`connector-pairing:${installationId}`}))`;
        const activeImport = await tx`SELECT j.id FROM tally_sync_jobs j JOIN tally_connectors c ON c.id=j.connector_id
          WHERE c.installation_id=${installationId} AND c.id<>${found[0].id}
          AND c.status='active' AND c.revoked_at IS NULL AND j.status='running'
          AND COALESCE(j.last_progress_at,j.started_at)>now()-(${config.tallyStalledRunMinutes||30}::integer * interval '1 minute')
          LIMIT 1`;
        if(activeImport.length)throw Object.assign(new Error('An import is actively progressing on this installation. Leave the current connector running; re-pair after completion. If the existing connection genuinely needs recovery, the Owner must disable it first. No pairing was changed.'),{status:409,code:'SYNC_IN_PROGRESS'});
        const result = await tx`UPDATE tally_connectors SET
            profile_name=${profileName}, installation_id=${installationId}, machine_name=${machineName}, agent_version=${agentVersion},
            pairing_code_hash=NULL, pairing_expires_at=NULL, access_token_hash=${hash(accessToken)},
            refresh_token_hash=${hash(refreshToken)}, access_token_expires_at=${accessExpiresAt},
            refresh_token_expires_at=${refreshExpiresAt}, last_seen_at=now()
          WHERE id=${found[0].id} AND pairing_code_hash=${hash(code)} AND pairing_expires_at > now()
            AND status='active' AND revoked_at IS NULL
          RETURNING id`;
        if (result.length) {
          await tx`UPDATE tally_connectors SET status='revoked',revoked_at=now()
            WHERE installation_id=${installationId} AND id<>${result[0].id} AND status='active' AND revoked_at IS NULL`;
        }
        return result;
      });
      if (!paired.length) {
        const error = new Error('Invalid or expired pairing code.');
        error.status = 401;
        throw error;
      }
      return {
        ok: true,
        connectorId: paired[0].id,
        accessToken,
        accessTokenExpiresAt: accessExpiresAt.toISOString(),
        refreshToken,
        apiBaseUrl: found[0].api_base_url,
        syncIntervalSeconds: 3600,
        heartbeatIntervalSeconds: 60,
        historyFinancialYears: 6
      };
    },
    async refresh(refreshToken) {
      const database = requireDb(); const token = clean(refreshToken, 512);
      if (!token) throw invalidRefreshToken();
      const rows = await database`SELECT id FROM tally_connectors
        WHERE refresh_token_hash=${hash(token)} AND refresh_token_expires_at > now()
          AND status='active' AND revoked_at IS NULL`;
      if (!rows.length) throw invalidRefreshToken();
      const { accessToken, refreshToken: nextRefreshToken } = tokenPair();
      const { accessExpiresAt, refreshExpiresAt } = tokenTimes();
      const rotated = await database`UPDATE tally_connectors SET access_token_hash=${hash(accessToken)},
          refresh_token_hash=${hash(nextRefreshToken)}, access_token_expires_at=${accessExpiresAt},
          refresh_token_expires_at=${refreshExpiresAt}, last_seen_at=now()
        WHERE id=${rows[0].id} AND refresh_token_hash=${hash(token)}
          AND refresh_token_expires_at > now() AND status='active' AND revoked_at IS NULL
        RETURNING id`;
      if (!rotated.length) throw invalidRefreshToken();
      return {
        ok: true,
        connectorId: rotated[0].id,
        accessToken,
        accessTokenExpiresAt: accessExpiresAt.toISOString(),
        refreshToken: nextRefreshToken,
        syncIntervalSeconds: 3600,
        heartbeatIntervalSeconds: 60,
        historyFinancialYears: 6
      };
    },
    async status({ readOnly = false } = {}) {
      const database = requireDb();
      if (!readOnly) await markStalledRuns(database,config.tallyStalledRunMinutes || 30);
      const connectors = await database`SELECT c.id,c.profile_name,c.expected_company_name,c.machine_name,c.agent_version,c.status,c.created_at,c.last_seen_at,
        (SELECT max(s.completed_at) FROM tally_upload_sessions s WHERE s.connector_id=c.id AND s.status='stored') AS last_sync_at,c.revoked_at,c.pairing_expires_at,
        h.tally_available,h.selected_company,h.open_companies,h.updated_at AS heartbeat_at,
        (SELECT max(j.last_progress_at) FROM tally_sync_jobs j WHERE j.connector_id=c.id AND j.status='running') AS upload_progress_at
        FROM tally_connectors c LEFT JOIN tally_connector_heartbeats h ON h.connector_id=c.id ORDER BY c.created_at DESC`;
      const jobs = await database`SELECT id,connector_id,company_name,company_guid,status,message,record_count,started_at,completed_at FROM tally_sync_jobs ORDER BY started_at DESC LIMIT 20`;
      // Delivery evidence is separate from indexed record totals. Read metadata
      // for the latest upload of active connectors only; never load XML here.
      const uploads = await database`WITH latest AS (
        SELECT DISTINCT ON (s.connector_id) s.id,s.connector_id,s.sync_job_id,s.status,s.created_at,s.completed_at
        FROM tally_upload_sessions s JOIN tally_connectors c ON c.id=s.connector_id
        WHERE c.status='active' AND c.revoked_at IS NULL
        ORDER BY s.connector_id,s.created_at DESC,s.id DESC)
        SELECT s.*,p.received_chunks,p.last_chunk_at FROM latest s
        LEFT JOIN LATERAL (SELECT count(*)::integer AS received_chunks,max(k.created_at) AS last_chunk_at
          FROM tally_upload_chunks k WHERE k.session_id=s.id) p ON true
        ORDER BY s.created_at DESC LIMIT 20`;
      return { connectors: connectors.map(connector => ({ ...connector, connector_version:connector.heartbeat_at ? connector.agent_version : null,connection_state: connectorConnectionState(connector) })), jobs,uploads };
    },
    async revoke(id) { const database = requireDb(); const result = await database`UPDATE tally_connectors SET status='revoked',revoked_at=now() WHERE id=${id} AND status='active' RETURNING id`; if (!result.length) { const error = new Error('Active connector not found.'); error.status = 404; throw error; } },
    async authenticate(headers) {
      const database = requireDb();
      const authorization = clean(headers.authorization, 600);
      const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
      if (authorization && !bearer) { const error = new Error('Invalid connector credentials.'); error.status = 401; throw error; }
      if (bearer) {
        const rows = await database`SELECT * FROM tally_connectors WHERE access_token_hash=${hash(bearer)}
          AND access_token_expires_at > now() AND status='active' AND revoked_at IS NULL LIMIT 1`;
        if (!rows.length) { const error = new Error('Invalid or expired connector access token.'); error.status = 401; throw error; }
        return rows[0];
      }
      const token = clean(headers['x-gi-token'], 512); const orgId = clean(headers['x-gi-org'], 120);
      if (!token || orgId !== config.tallyConnectorOrgId) { const error = new Error('Invalid connector credentials.'); error.status = 401; throw error; }
      const rows = await database`SELECT * FROM tally_connectors WHERE token_hash=${hash(token)} AND status='active' AND revoked_at IS NULL LIMIT 1`;
      if (!rows.length) { const error = new Error('Invalid connector credentials.'); error.status = 401; throw error; }
      return rows[0];
    },
    async heartbeat(connector, body) {
      const database = requireDb(); const machine = clean(body.machineName, 255) || null; const selected = clean(body.selectedCompany) || null;
      if(body.connectorVersion!==undefined&&(typeof body.connectorVersion!=='string'||body.connectorVersion.length>100||!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(body.connectorVersion)))throw Object.assign(new Error('connectorVersion must be a build version such as 1.1.0.'),{status:422});
      const agentVersion = body.connectorVersion ?? (clean(body.agentVersion, 100) || null);
      const open = Array.isArray(body.openCompanies) ? body.openCompanies.map((item) => clean(item)).filter(Boolean).slice(0, 100) : [];
      if (selected && !sameCompany(selected, connector.expected_company_name)) { const error = new Error('Connector is bound to a different Tally company.'); error.status = 403; throw error; }
      const lastSyncAt = body.lastSyncAt && !Number.isNaN(Date.parse(body.lastSyncAt)) ? new Date(body.lastSyncAt) : null;
      await database.begin(async (tx) => {
        const [before]=await tx`SELECT agent_version FROM tally_connectors WHERE id=${connector.id} FOR UPDATE`;
        await tx`UPDATE tally_connectors SET machine_name=${machine},agent_version=COALESCE(${agentVersion},agent_version),
          last_seen_at=now(),last_sync_at=COALESCE(${lastSyncAt},last_sync_at) WHERE id=${connector.id}`;
        await tx`INSERT INTO tally_connector_heartbeats (connector_id,tally_available,selected_company,open_companies,last_sync_at,updated_at)
          VALUES (${connector.id},${body.tallyAvailable === true},${selected},${JSON.stringify(open)}::jsonb,${lastSyncAt},now())
          ON CONFLICT (connector_id) DO UPDATE SET tally_available=EXCLUDED.tally_available,selected_company=EXCLUDED.selected_company,open_companies=EXCLUDED.open_companies,last_sync_at=EXCLUDED.last_sync_at,updated_at=now()`;
        if(agentVersion&&before?.agent_version!==agentVersion)await tx`INSERT INTO audit_logs(user_id,entity,record_id,action,old_value,new_value,reason)
          VALUES(NULL,'TALLY_CONNECTOR',${connector.id},'VERSION_REPORTED',${JSON.stringify({connectorVersion:before?.agent_version??null})},${JSON.stringify({connectorVersion:agentVersion})},'Authenticated connector reported its build version.')`;
      });
      return {
        ok: true,
        connectorId: connector.id,
        readRequestIds:(await database`SELECT r.id FROM tally_read_requests r JOIN tally_companies c ON c.id=r.company_id WHERE r.connector_id=${connector.id} AND c.name=${connector.expected_company_name} AND r.status='REQUESTED' ORDER BY r.created_at,r.id LIMIT 20`).map(row=>row.id),
        syncIntervalSeconds: 3600,
        heartbeatIntervalSeconds: 60,
        historyFinancialYears: 6,
        lastSeenAt: new Date().toISOString(),
        lastSyncAt: lastSyncAt?.toISOString() ?? null
      };
    },
    async start(connector, body) {
      const metadata=collectionMetadata(body.collectionMetadata);
      const requests=readRequestIds(body.readRequestIds);
      const database = requireDb(); const company = clean(body.companyName || body.company); const from = clean(body.syncFrom || body.from, 10); const to = clean(body.syncTo || body.to, 10);
      const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
      if (!sameCompany(company, connector.expected_company_name) || !validDate(from) || !validDate(to) || from > to) { const error = new Error('Invalid company or sync window.'); error.status = 422; throw error; }
      const [knownCompany]=await database`SELECT tally_guid FROM tally_companies WHERE name=${company}`;
      if(knownCompany?.tally_guid&&(!clean(body.companyGuid)||knownCompany.tally_guid.trim().toLowerCase()!==clean(body.companyGuid).toLowerCase()))throw Object.assign(new Error('Company GUID is missing or does not match the imported company. Review connector company selection.'),{status:422});
      // A token refresh/restart must resume the same immutable package rather than
      // create another historical upload. Connector and exact source scope match.
      const syncId=clean(body.syncId,200);
      if(syncId){
        const [prior]=await database`SELECT id,sync_job_id FROM tally_upload_sessions WHERE connector_id=${connector.id}
          AND sync_id=${syncId} AND company_name=${company} AND sync_from=${from} AND sync_to=${to}
          AND company_guid IS NOT DISTINCT FROM ${clean(body.companyGuid)||null}
          AND collection_metadata=${database.json(metadata)} AND read_request_ids=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(requests)}::text::jsonb)::uuid)
          AND status IN ('receiving','stored') ORDER BY created_at DESC,id DESC LIMIT 1`;
        if(prior && (!body.syncJobId || clean(body.syncJobId,80)===prior.sync_job_id)){
          const chunks=await database`SELECT field_name,count(*)::integer AS n,min(sequence) AS first,max(sequence) AS last FROM tally_upload_chunks WHERE session_id=${prior.id} GROUP BY field_name`;
          return {sessionId:prior.id,syncJobId:prior.sync_job_id,receivedChunks:Object.fromEntries(chunks.filter(c=>c.first===0&&c.last+1===c.n).map(c=>[c.field_name,c.n]))};
        }
      }
      const sessionId = crypto.randomUUID();
      let jobId = clean(body.syncJobId, 80);
      if (jobId) {
        const existing = await database`SELECT id,status FROM tally_sync_jobs
          WHERE id=${jobId} AND connector_id=${connector.id} AND company_name=${company}`;
        if (!existing.length) { const error = new Error('Sync job is unavailable.'); error.status = 404; throw error; }
        const stored=await database`SELECT id FROM tally_upload_sessions WHERE sync_job_id=${jobId} AND connector_id=${connector.id}
          AND company_name=${company} AND sync_from=${from} AND sync_to=${to} AND status='stored' ORDER BY completed_at DESC LIMIT 1`;
        if(stored.length)return {sessionId:stored[0].id,syncJobId:jobId};
        await database`UPDATE tally_sync_jobs SET status='running',last_progress_at=now(),completed_at=NULL WHERE id=${jobId}`;
      } else {
        jobId = crypto.randomUUID();
      }
      await database.begin(async (tx) => {
        if(requests.length){
          const eligible=await tx`SELECT r.id FROM tally_read_requests r JOIN tally_companies c ON c.id=r.company_id WHERE r.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(requests)}::text::jsonb)::uuid) AND r.connector_id=${connector.id} AND c.name=${company} AND r.status='REQUESTED' FOR UPDATE OF r`;
          if(eligible.length!==requests.length)throw Object.assign(new Error('Read requests do not belong to this connector/company or are no longer pending.'),{status:422});
        }
        if (!body.syncJobId) await tx`INSERT INTO tally_sync_jobs(id,connector_id,company_name,company_guid,status) VALUES(${jobId},${connector.id},${company},${clean(body.companyGuid)||null},'running')`;
        await tx`INSERT INTO tally_upload_sessions(id,connector_id,sync_job_id,sync_id,company_name,company_guid,sync_from,sync_to,status,collection_metadata,read_request_ids)
          VALUES(${sessionId},${connector.id},${jobId},${clean(body.syncId, 200)||null},${company},${clean(body.companyGuid)||null},${from},${to},'receiving',${tx.json(metadata)},ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(requests)}::text::jsonb)::uuid))`;
        await tx`INSERT INTO audit_logs(entity,record_id,action,new_value,reason) VALUES('TALLY_UPLOAD',${sessionId},'SESSION_STARTED',${JSON.stringify({connectorId:connector.id,company,from,to,collectionMetadata:metadata})},'Authenticated connector started a read-only source upload.')`;
        await observeSource(tx,body,jobId,sessionId);
      });
      return { sessionId, syncJobId: jobId };
    },
    async startJob(connector, body) {
      const database = requireDb(); const company = clean(body.companyName); const from = clean(body.syncFrom, 10); const to = clean(body.syncTo, 10);
      const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
      if (!sameCompany(company, connector.expected_company_name) || !validDate(from) || !validDate(to) || from > to) { const error = new Error('Invalid company or sync window.'); error.status = 422; throw error; }
      const jobId = crypto.randomUUID();
      await database`INSERT INTO tally_sync_jobs(id,connector_id,company_name,company_guid,status)
        VALUES(${jobId},${connector.id},${company},${clean(body.companyGuid)||null},'running')`;
      await observeSource(database,body,jobId);
      return { syncJobId: jobId };
    },
    async progress(connector, body) {
      const database = requireDb(); const percent = Number(body.progressPct); const count = Number(body.recordCount);
      const rows = await database`UPDATE tally_sync_jobs SET last_progress_at=now(),record_count=CASE WHEN ${Number.isInteger(count) && count >= 0} THEN ${count} ELSE record_count END,
        message=${clean(body.message || body.progressStep, 500) || null} WHERE id=${body.jobId} AND connector_id=${connector.id} AND status='running' RETURNING id`;
      if (!rows.length) { const error = new Error('Sync job is unavailable.'); error.status = 404; throw error; }
      return { progressPct: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null };
    },
    async completeJob(connector, body) {
      const database = requireDb(); const jobId = clean(body.jobId, 80); const status = clean(body.status, 30).toLowerCase();
      const finalStatus = status === 'succeeded' || status === 'success' ? 'stored' : status;
      if (!['stored', 'failed', 'quarantined'].includes(finalStatus)) { const error = new Error('Invalid sync job completion status.'); error.status = 422; throw error; }
      const count = Number(body.recordCount);
      const recordCount = Number.isInteger(count) && count >= 0 ? count : null;
      const message = clean(body.message, 500) || null;
      const lastSyncAt = body.lastSyncAt && !Number.isNaN(Date.parse(body.lastSyncAt)) ? new Date(body.lastSyncAt) : null;
      const rows = await database`UPDATE tally_sync_jobs SET status=${finalStatus},
          record_count=COALESCE(${recordCount},record_count),message=${message},completed_at=now()
        WHERE id=${jobId} AND connector_id=${connector.id} AND status='running' RETURNING id`;
      if (!rows.length) { const error = new Error('Sync job is unavailable.'); error.status = 404; throw error; }
      if (finalStatus === 'stored') await database`UPDATE tally_connectors SET last_seen_at=now(),last_sync_at=COALESCE(${lastSyncAt},now()) WHERE id=${connector.id}`;
      return { ok: true };
    },
    async append(connector, body) {
      const database = requireDb(); const field = clean(body.field, 80); const sequence = Number(body.sequence); const content = String(body.content || '');
      if (!supportedFields.has(field) || !Number.isInteger(sequence) || sequence < 0 || sequence > 100_000 || content.length > 6_000_000) { const error = new Error('Invalid upload chunk.'); error.status = 422; throw error; }
      const stored=await database`SELECT id FROM tally_upload_sessions WHERE id=${body.sessionId} AND connector_id=${connector.id} AND status='stored'`;
      if(stored.length){
        const prior=await database`SELECT content=${content} AS matches FROM tally_upload_chunks WHERE session_id=${body.sessionId} AND field_name=${field} AND sequence=${sequence}`;
        if(prior[0]?.matches)return;
        const error=new Error('Stored upload differs from retried chunk; create a new sync session.');error.status=409;throw error;
      }
      return database.begin(async tx=>{
      await tx`SELECT pg_advisory_xact_lock(hashtext(${body.sessionId}))`;
      const session = await tx`SELECT s.id,EXISTS(SELECT 1 FROM tally_sync_jobs j WHERE j.id=s.sync_job_id AND j.message='Indexing retained XML') AS indexing_requested FROM tally_upload_sessions s WHERE s.id=${body.sessionId} AND s.connector_id=${connector.id} AND s.status='receiving' FOR UPDATE`;
      if (!session.length) { const error = new Error('Upload session is unavailable.'); error.status = 404; throw error; }
      if(session[0].indexing_requested){
        const prior=await tx`SELECT content=${content} AS matches FROM tally_upload_chunks WHERE session_id=${body.sessionId} AND field_name=${field} AND sequence=${sequence}`;
        if(prior[0]?.matches)return;
        throw Object.assign(new Error('Finalizing uploads are immutable; create a new sync session for different chunks.'),{status:409});
      }
      const inserted=await tx`INSERT INTO tally_upload_chunks(session_id,field_name,sequence,content) VALUES(${body.sessionId},${field},${sequence},${content}) ON CONFLICT(session_id,field_name,sequence) DO NOTHING RETURNING sequence`;
      if(!inserted.length){
        const prior=await tx`SELECT content=${content} AS matches FROM tally_upload_chunks WHERE session_id=${body.sessionId} AND field_name=${field} AND sequence=${sequence}`;
        if(!prior[0]?.matches)throw Object.assign(new Error('Chunk differs from retained data; create a new sync session.'),{status:409});
      }
      await tx`UPDATE tally_sync_jobs SET last_progress_at=now() WHERE id=(SELECT sync_job_id FROM tally_upload_sessions WHERE id=${body.sessionId}) AND status='running'`;
      });
    },
  };
}
