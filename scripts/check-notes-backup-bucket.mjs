const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: deployToken,
    NOTES_BACKUP_R2_BUCKET: bucket, NOTES_BACKUP_R2_READ_TOKEN: readToken,
    WORKER_NAME: worker, S3_BUCKET: publicBucket } = process.env;

if (!/^[a-f0-9]{32}$/i.test(account ?? '') || !deployToken || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(worker ?? '')) {
    throw new Error('Valid Worker deployment configuration is required.');
}
if (bucket && (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || bucket === publicBucket)) {
    throw new Error('Use a distinct private notes backup bucket.');
}

async function get(path, token, additionalHeaders) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
        headers: { Authorization: `Bearer ${token}`, ...additionalHeaders },
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Notes backup storage verification returned HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.success !== true) throw new Error('Could not verify notes backup storage');
    return payload.result;
}

const settings = await get(`workers/scripts/${worker}/settings`, deployToken);
if (!Array.isArray(settings?.bindings)) throw new Error('Could not read Worker binding metadata.');
const bindings = settings.bindings.filter(binding => binding?.name === 'NOTES_BACKUPS');
const existing = bindings[0];
if (bindings.length > 1 || (existing && (existing.type !== 'r2_bucket' || existing.bucket_name !== bucket
    || (existing.jurisdiction != null && existing.jurisdiction !== 'default')))) {
    throw new Error('Deployment would remove or change the existing notes backup binding.');
}
if (!bucket) process.exit(0);

if (process.argv.includes('--after-deploy')) {
    if (!existing) throw new Error('The deployed Worker is missing the notes backup binding.');
    console.log('Verified the deployed notes backup binding.');
    process.exit(0);
}
if (!readToken) {
    if (!existing) throw new Error('A separate R2 read token is required to verify a new backup binding.');
    console.log('Preserving the existing notes backup binding. R2 public access is managed in Cloudflare.');
    process.exit(0);
}

const bucketPath = `r2/buckets/${bucket}`;
const [details, managed, custom] = await Promise.all(['', '/domains/managed', '/domains/custom']
    .map(suffix => get(bucketPath + suffix, readToken, { 'cf-r2-jurisdiction': 'default' })));
if (details?.name !== bucket || details.storage_class !== 'Standard' || managed?.enabled !== false
    || !Array.isArray(custom?.domains) || custom.domains.length) {
    throw new Error('Notes backups need a Standard R2 bucket with no public endpoint.');
}
console.log('Verified dedicated Standard R2 backup storage with no public endpoints.');
