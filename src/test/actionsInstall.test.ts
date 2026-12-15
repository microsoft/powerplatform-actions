// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.
import { assert, should, use } from "chai";
import * as sinonChai from "sinon-chai";
import rewiremock from "./rewiremock";
import { restore, stub } from "sinon";
import { PacInstalledEnvVarName, PacPathEnvVarName } from "../lib/runnerParameters";
import Sinon = require("sinon");
import * as os from 'os';
import * as path from 'node:path';
import { constants } from 'node:fs';

should();
use(sinonChai);

describe("actions-install tests", () => {
    let pathValue: string;
    const addToolsToPath = 'add-tools-to-path';
    const usePreinstalledPac = 'use-preinstalled-pac';
    let inputs: { [key: string]: string };
    const execStub = stub();
    const writeFileStub = stub();
    const rmStub = stub();
    const exportVariableStub = stub();
    const toolDirectory = path.resolve(os.tmpdir(), 'powerplatform-actions-test');
    const configFile = path.join(toolDirectory, 'nuget.config');
    let installedValue: string | undefined;
    let githubActionsValue: string | undefined;
    let osPlatformStub: Sinon.SinonStub<unknown[], unknown> = stub();

    beforeEach(() => {
        pathValue = '';
        inputs = {};
        installedValue = process.env[PacInstalledEnvVarName];
        githubActionsValue = process.env.GITHUB_ACTIONS;
        delete process.env[PacInstalledEnvVarName];
        delete process.env.GITHUB_ACTIONS;
        for (const mock of [execStub, writeFileStub, rmStub, exportVariableStub]) {
            mock.reset();
        }
        execStub.resolves({ exitCode: 0, stdout: '', stderr: '' });
        writeFileStub.resolves();
        rmStub.resolves();
        osPlatformStub = Sinon.stub(os, 'platform');
    });
    afterEach(() => {
        osPlatformStub.restore();
        restore();
        if (installedValue === undefined) delete process.env[PacInstalledEnvVarName];
        else process.env[PacInstalledEnvVarName] = installedValue;
        if (githubActionsValue === undefined) delete process.env.GITHUB_ACTIONS;
        else process.env.GITHUB_ACTIONS = githubActionsValue;
    });

    async function callActionWithMocks(): Promise<void> {
        const toolInstaller = await rewiremock.around(
            () => import("../actions/actions-install/index"),
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (mock: any) => {
                mock(() => import("@actions/core")).with({
                    getInput: (name: string) => inputs[name],
                    startGroup: () => undefined,
                    endGroup: () => undefined,
                    info: () => undefined,
                    exportVariable: exportVariableStub,
                    addPath: (path: string) => pathValue = path,
                    warning: () => undefined,
                    setSecret: () => undefined
                });
                mock(() => import("@actions/io")).with({
                    which: () => Promise.resolve("path/to/pac")
                });
                mock(() => import("@actions/exec")).with({
                    getExecOutput: execStub
                });
                mock(() => import("node:fs/promises")).with({
                    constants,
                    mkdtemp: async () => toolDirectory,
                    writeFile: writeFileStub,
                    rm: rmStub,
                    access: async () => undefined
                });
            });
        await toolInstaller.main();
    }

    function setupTest(platform: string, addTools: string, preinstalledPac?: string) {
        osPlatformStub.returns(platform);
        inputs[addToolsToPath] = addTools;
        if (preinstalledPac) {
            inputs[usePreinstalledPac] = preinstalledPac;
        }
    }

    function assertPathNotEmpty() {
        assert.isNotEmpty(pathValue);
        assert.isTrue(!pathValue.endsWith('pac') && !pathValue.endsWith('pac.exe'));
    }

    function assertPathEmpty() {
        assert.isEmpty(pathValue);
    }

    it("calls actions-install with add-tools-to-path true and calls addPath", async function () {
        setupTest('win32', 'true');
        await callActionWithMocks();
        assertPathNotEmpty();
    });

    it("calls actions-install with add-tools-to-path false and does not call addPath", async function () {
        setupTest('win32', 'false');
        await callActionWithMocks();
        assertPathEmpty();
    });

    it("calls actions-install with add-tools-to-path true + use-preinstalled-pac value and calls addPath", async function () {
        setupTest('win32', 'true', 'out/pac/tools/pac.exe');
        await callActionWithMocks();
        assertPathNotEmpty();
    });

    it("calls actions-install with add-tools-to-path false + use-preinstalled-pac value and does not call addPath", async function () {
        setupTest('win32', 'false', 'out/pac/tools/pac.exe');
        await callActionWithMocks();
        assertPathEmpty();
    });

    it("calls actions-install using dotnetInstall with add-tools-to-path true and calls addPath", async function () {
        setupTest('linux', 'true');
        await callActionWithMocks();
        assertPathNotEmpty();
    });

    it("calls actions-install using dotnetInstall with add-tools-to-path false and does nots addPath", async function () {
        setupTest('linux', 'false');
        await callActionWithMocks();
        assertPathEmpty();
    });

    for (const platform of ['win32', 'linux', 'darwin']) {
        const command = platform === 'win32' ? 'nuget' : 'dotnet';
        const configOption = platform === 'win32' ? '-ConfigFile' : '--configfile';
        const sourceOption = platform === 'win32' ? '-source' : 'source';
        const publicFeed = 'https://api.nuget.org/v3/index.json';

        for (const feed of ['', publicFeed, 'https://example.test/nuget/index.json', './local-feed']) {
            it(`isolates ${platform} installation with feed ${feed || '(default)'}`, async () => {
                setupTest(platform, 'false');
                inputs['nuget-feed-override'] = feed;
                await callActionWithMocks();

                assert.isTrue(path.isAbsolute(configFile));
                assert.equal(writeFileStub.firstCall.args[0], configFile);
                assert.include(writeFileStub.firstCall.args[1], '<packageSources><clear /></packageSources>');
                assert.equal(execStub.callCount, 2);
                const sourceArgs: string[] = execStub.firstCall.args[1];
                assert.equal(execStub.firstCall.args[0], command);
                assert.equal(sourceArgs[sourceArgs.indexOf(sourceOption) + 1], feed || publicFeed);
                const installArgs: string[] = execStub.secondCall.args[1];
                assert.equal(execStub.secondCall.args[0], command);
                assert.equal(installArgs[0], platform === 'win32' ? 'install' : 'tool');
                for (const call of execStub.getCalls()) {
                    const commandArgs: string[] = call.args[1];
                    assert.include(commandArgs, configOption);
                    assert.equal(commandArgs[commandArgs.indexOf(configOption) + 1], configFile);
                }
                assert.isTrue(rmStub.calledOnceWithExactly(configFile, { force: true }));
                assert.isTrue(exportVariableStub.calledWith(PacInstalledEnvVarName, 'true'));
                assert.isTrue(exportVariableStub.calledWith(PacPathEnvVarName));
            });
        }

        it(`preserves authenticated feed arguments on ${platform}`, async () => {
            setupTest(platform, 'false');
            inputs['nuget-feed-override'] = 'https://example.test/private/index.json';
            inputs['nuget-feed-username'] = 'test-user';
            inputs['nuget-feed-password'] = 'test-password';
            await callActionWithMocks();

            const sourceArgs: string[] = execStub.firstCall.args[1];
            assert.includeMembers(sourceArgs, [
                platform === 'win32' ? '-username' : '--username', 'test-user',
                platform === 'win32' ? '-password' : '--password', 'test-password'
            ]);
            assert.equal(sourceArgs.includes('--store-password-in-clear-text'), platform !== 'win32');
            assert.isTrue(rmStub.calledOnceWithExactly(configFile, { force: true }));
        });

        for (const failure of ['write', 'source', 'install']) {
            it(`cleans up and propagates ${failure} failure on ${platform}`, async () => {
                setupTest(platform, 'false');
                const error = new Error(`${failure} failed`);
                if (failure === 'write') writeFileStub.rejects(error);
                else execStub.onCall(failure === 'source' ? 0 : 1).rejects(error);

                let caught: unknown;
                try {
                    await callActionWithMocks();
                } catch (error) {
                    caught = error;
                }
                assert.strictEqual(caught, error);
                assert.equal(execStub.callCount, failure === 'write' ? 0 : failure === 'source' ? 1 : 2);
                assert.isTrue(rmStub.calledOnceWithExactly(configFile, { force: true }));
                assert.isTrue(exportVariableStub.notCalled);
            });
        }
    }

    it("does not install or write configuration when PAC is already installed", async () => {
        process.env[PacInstalledEnvVarName] = 'true';
        await callActionWithMocks();
        assert.isTrue(execStub.notCalled);
        assert.isTrue(writeFileStub.notCalled);
    });

    it("does not install or write configuration when using preinstalled PAC", async () => {
        setupTest('linux', 'false', 'tools/pac');
        await callActionWithMocks();
        assert.isTrue(execStub.notCalled);
        assert.isTrue(writeFileStub.notCalled);
    });
});
