// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

function run(command, args, options) {
    const result = spawnSync(command, args, {
        encoding: 'utf8',
        timeout: 5 * 60 * 1000,
        ...options
    });
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${command} failed with status ${result.status}`);
    return result.stdout;
}

function exportedVariable(content, name) {
    const lines = content.split(/\r?\n/);
    const start = lines.findIndex(line => line.startsWith(`${name}<<`));
    assert.notEqual(start, -1, `${name} was not exported`);
    const delimiter = lines[start].slice(name.length + 2);
    assert.equal(lines[start + 2], delimiter, `${name} has an unexpected value format`);
    return lines[start + 1];
}

async function main() {
    const bundle = path.resolve(__dirname, '..', 'dist', 'actions', 'actions-install', 'index.js');
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'pac-installer-validation-'));
    try {
        const checkout = path.join(scratch, 'checkout');
        const temp = path.join(scratch, 'temp');
        await fs.mkdir(checkout);
        await fs.mkdir(temp);
        const checkoutConfig = path.join(checkout, 'NuGet.Config');
        const config = '<?xml version="1.0" encoding="utf-8"?><configuration><packageSources><clear /><add key="checkout-only" value="./missing-feed" /></packageSources></configuration>';
        await fs.writeFile(checkoutConfig, config);

        const env = { ...process.env };
        // The smoke test must not use workflow credentials or ambient action inputs.
        for (const name of Object.keys(env)) {
            if (name.startsWith('INPUT_') || name.startsWith('GITHUB_') || name.startsWith('POWERPLATFORMTOOLS_')) {
                delete env[name];
            }
        }
        Object.assign(env, {
            TMPDIR: temp,
            TMP: temp,
            TEMP: temp,
            DOTNET_CLI_TELEMETRY_OPTOUT: '1',
            DOTNET_NOLOGO: '1',
            NUGET_PACKAGES: path.join(scratch, 'packages'),
            NUGET_HTTP_CACHE_PATH: path.join(scratch, 'http-cache')
        });

        for (const feed of ['', 'https://api.nuget.org/v3/index.json']) {
            console.log(`Validating ${os.platform()} installer with ${feed || 'default feed'}`);
            const envFile = path.join(scratch, 'github-env');
            await fs.writeFile(envFile, '');
            run(process.execPath, [
                '-e',
                'require(process.argv[1]).main().catch(error => { console.error(error); process.exitCode = 1; });',
                bundle
            ], {
                cwd: checkout,
                env: { ...env, GITHUB_ENV: envFile, 'INPUT_NUGET-FEED-OVERRIDE': feed }
            });

            const exports = await fs.readFile(envFile, 'utf8');
            assert.equal(exportedVariable(exports, 'POWERPLATFORMTOOLS_PACINSTALLED'), 'true');
            const pacPath = exportedVariable(exports, 'POWERPLATFORMTOOLS_PACPATH');
            assert.ok(path.isAbsolute(pacPath));
            const output = run(pacPath, ['help'], { cwd: checkout, env });
            assert.match(output, /Microsoft PowerPlatform CLI/i);
            assert.equal(await fs.readFile(checkoutConfig, 'utf8'), config);
            const toolDirectories = (await fs.readdir(temp)).filter(name => name.startsWith('powerplatform-actions-'));
            assert.ok(toolDirectories.length > 0, 'Installer did not use the isolated temporary directory');
            for (const directory of toolDirectories) {
                await assert.rejects(fs.access(path.join(temp, directory, 'nuget.config')), { code: 'ENOENT' });
            }
        }
        console.log('PAC installation, execution, checkout-source isolation, and configuration cleanup passed.');
    } finally {
        await fs.rm(scratch, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
