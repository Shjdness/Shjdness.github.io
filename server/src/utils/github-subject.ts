export async function githubSubject(uid: number, openid: string | undefined): Promise<string | undefined> {
    const match = /^([1-9][0-9]*)(?:\.0)?$/.exec(openid ?? '');
    if (!match || match[0] !== openid || !Number.isSafeInteger(uid) || uid < 1) return;
    const bytes = new TextEncoder().encode(`github-user:v1:${uid}:${match[1]}`);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
