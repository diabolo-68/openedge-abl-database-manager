#!/usr/bin/env node
// publish.js — Package and publish OpenEdge ABL - Database Manager to the VS Code Marketplace and OpenVSX
//
// This is the only publish logic: publish.sh and publish.ps1 are wrappers around it.
//
// vsce and ovsx read the tokens from VSCE_PAT and OVSX_PAT themselves, so they never appear on a command line.
// On Linux, a token missing from the environment is read from ~/.profile, because shells spawned by a
// Flatpak VSCodium do not load it.

const { execFileSync, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// A new option also goes in the switch list of publish.ps1.
const OPTIONS = ['--dry-run', '--skip-marketplace', '--skip-openvsx', '--force', '--check-tokens'];

const USAGE = `Usage:
  node publish.js                     package + publish to both
  node publish.js --dry-run           package only
  node publish.js --skip-openvsx      skip OpenVSX
  node publish.js --skip-marketplace  skip Marketplace
  node publish.js --force             do not ask for confirmation when there are uncommitted changes
  node publish.js --check-tokens      report whether the tokens are available, without printing them`;

const TOKENS = [
    { name: 'VSCE_PAT', url: 'https://dev.azure.com (Personal Access Tokens, Marketplace scope)' },
    { name: 'OVSX_PAT', url: 'https://open-vsx.org/user-settings/tokens' },
];

/** The packaged extension goes to dist-vsix/ (ignored by git) */
const OUT_DIR = 'dist-vsix';

// --- Helpers ---
const color = (code) => (text) => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const red = color(31);
const green = color(32);
const yellow = color(33);
const cyan = color(36);
const gray = color(90);

/**
 * Command that starts a tool installed in node_modules with node itself, from the "bin" entry of its
 * package.json. The shims in node_modules/.bin are not used: a node_modules installed from Windows has
 * shims that are not executable on Linux.
 */
function tool(packageName, binName, args) {
    const pkgFile = require.resolve(`${packageName}/package.json`, { paths: [__dirname] });
    const { bin } = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    const script = typeof bin === 'string' ? bin : bin[binName];
    return [process.execPath, [path.join(path.dirname(pkgFile), script), ...args]];
}

function run([file, args]) {
    console.log(`  > ${path.basename(args[0])} ${args.slice(1).join(' ')}`);
    try {
        execFileSync(file, args, { stdio: 'inherit', cwd: __dirname });
        return true;
    } catch {
        return false;
    }
}

function runCapture([file, args]) {
    try {
        execFileSync(file, args, { stdio: 'pipe', cwd: __dirname });
        return true;
    } catch {
        return false;
    }
}

const vsce = (...args) => tool('@vscode/vsce', 'vsce', args);
const ovsx = (...args) => tool('ovsx', 'ovsx', args);

/** A tool that is not installed counts as a failed check. */
function toolWorks(command) {
    try {
        return runCapture(command());
    } catch {
        return false;
    }
}

function fail(message) {
    console.error(red(message));
    process.exit(1);
}

function header(text, paint) {
    console.log('\n' + paint('='.repeat(48)));
    console.log(paint('  ' + text));
    console.log(paint('='.repeat(48)) + '\n');
}

function ask(question) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        let answer = '';
        rl.on('close', () => resolve(answer));
        rl.question(question, (text) => {
            answer = text;
            rl.close();
        });
    });
}

function parseArgs(args) {
    return {
        dryRun: args.includes('--dry-run'),
        skipMarketplace: args.includes('--skip-marketplace'),
        skipOpenVSX: args.includes('--skip-openvsx'),
        force: args.includes('--force'),
        checkTokens: args.includes('--check-tokens'),
        help: args.includes('--help') || args.includes('-h'),
        unknown: args.filter((arg) => !OPTIONS.includes(arg) && arg !== '--help' && arg !== '-h'),
    };
}

function loadToken(name, env = process.env) {
    if (env[name] || process.platform === 'win32') {
        return;
    }
    try {
        // Load ~/.profile in a child shell so only this token is taken from it.
        const value = execFileSync('bash', ['-c', '. "$HOME/.profile" >/dev/null 2>&1; printf %s "${!1:-}"', '_', name], {
            env,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        if (value) {
            env[name] = value;
        }
    } catch {
        // No bash or no readable ~/.profile: the token stays missing and is reported below.
    }
}

function requireToken({ name, url }) {
    if (process.env[name]) {
        return;
    }
    if (process.platform === 'win32') {
        console.error(red(`ERROR: ${name} environment variable not set.`));
        console.error(red(`       Set it with: $env:${name} = "your-token"`));
    } else {
        console.error(red(`ERROR: ${name} is not set in the environment or in ~/.profile.`));
        console.error(red(`       Add this line to ~/.profile: export ${name}="your-token"`));
    }
    console.error(gray(`       Get a token at: ${url}`));
    process.exit(1);
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const { dryRun, skipMarketplace, skipOpenVSX, force } = options;

    if (options.unknown.length > 0) {
        console.error(red(`ERROR: Unknown option: ${options.unknown.join(' ')}`));
        console.error(USAGE);
        process.exit(2);
    }
    if (options.help) {
        console.log(USAGE);
        return;
    }

    TOKENS.forEach(({ name }) => loadToken(name));

    if (options.checkTokens) {
        TOKENS.forEach(({ name }) => console.log(`${name}: ${process.env[name] ? 'set' : 'missing'}`));
        process.exit(TOKENS.every(({ name }) => process.env[name]) ? 0 : 1);
    }

    // --- Read version from package.json ---
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    const { version, name, displayName } = pkg;
    const vsixFile = path.join(OUT_DIR, `${name}-${version}.vsix`);

    header(`${displayName} publish - v${version}`, cyan);

    // --- Pre-flight checks ---
    console.log('[check] Verifying tools...');

    if (!toolWorks(() => vsce('--version'))) {
        fail('ERROR: @vscode/vsce not found. Run: npm install --save-dev @vscode/vsce');
    }

    if (!skipOpenVSX && !dryRun) {
        // Stop rather than skip: a skipped store would still end with "published successfully"
        if (!toolWorks(() => ovsx('--version'))) {
            fail('ERROR: ovsx does not start. Run `npm install` (or `npm ci`) on this system, or use --skip-openvsx.\n'
                + '       A node_modules installed on another OS lacks the native modules of ovsx.');
        }
    }

    // --- Check tokens (unless dry run) ---
    if (!dryRun) {
        if (!skipMarketplace) {
            requireToken(TOKENS[0]);
        }
        if (!skipOpenVSX) {
            requireToken(TOKENS[1]);
        }
    }

    // --- Check for uncommitted changes ---
    let status = '';
    try {
        status = execSync('git status --porcelain', { cwd: __dirname, encoding: 'utf8' }).trim();
    } catch {
        // git not available or not a repo, skip check
    }
    if (status) {
        console.warn(yellow('WARNING: You have uncommitted changes:'));
        status.split('\n').forEach((line) => console.warn(yellow('  ' + line)));
        console.warn('');
        if (!force && !/^y$/i.test((await ask('Continue anyway? (y/N) ')).trim())) {
            fail('Aborted.');
        }
    }

    // --- Package (vscode:prepublish runs the production esbuild build) ---
    console.log(green(`[1/3] Packaging ${vsixFile} ...`));
    fs.mkdirSync(path.join(__dirname, OUT_DIR), { recursive: true });
    if (!run(vsce('package', '--no-git-tag-version', '--no-dependencies', '--allow-missing-repository', '-o', vsixFile))) {
        fail('ERROR: vsce package failed.');
    }

    if (!fs.existsSync(path.join(__dirname, vsixFile))) {
        fail(`ERROR: Expected ${vsixFile} not found after packaging.`);
    }

    const sizeKB = Math.round(fs.statSync(path.join(__dirname, vsixFile)).size / 1024);
    console.log(gray(`      Packaged: ${vsixFile} (${sizeKB} KB)\n`));

    if (dryRun) {
        console.log(yellow(`[DRY RUN] Skipping publish. File ready: ${vsixFile}`));
        return;
    }

    // --- Publish to VS Code Marketplace ---
    if (!skipMarketplace) {
        console.log(green('[2/3] Publishing to VS Code Marketplace ...'));
        if (!run(vsce('publish', '--packagePath', vsixFile, '--allow-missing-repository'))) {
            fail('ERROR: VS Code Marketplace publish failed.');
        }
        console.log(gray('      VS Code Marketplace: OK\n'));
    } else {
        console.log(yellow('[2/3] Skipping VS Code Marketplace.\n'));
    }

    // --- Publish to OpenVSX ---
    if (!skipOpenVSX) {
        console.log(green('[3/3] Publishing to OpenVSX ...'));
        if (!run(ovsx('publish', vsixFile))) {
            fail('ERROR: OpenVSX publish failed.');
        }
        console.log(gray('      OpenVSX: OK\n'));
    } else {
        console.log(yellow('[3/3] Skipping OpenVSX.\n'));
    }

    // --- Done ---
    header(`v${version} published successfully!`, green);
}

if (require.main === module) {
    main();
}

module.exports = { OPTIONS, parseArgs, loadToken };
