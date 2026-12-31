const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('../.native-video/node_modules/playwright-core');

const cockpit = process.argv[2] ?? 'http://localhost:5173/';
const backend = 'http://localhost:4000/api/control';
const evidence = path.resolve(__dirname, '../.native-video/evidence');
const results = [];

function installVideoProbe() {
    const probes = new WeakMap();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    const ctx = canvas.getContext('2d');
    window.readVideoFrame = () => {
        const video = document.querySelector('video[data-testid="video-player"]');
        if (!video) return null;
        if (!probes.has(video)) {
            const probe = {};
            probes.set(video, probe);
            const observe = (_now, metadata) => {
                if (!video.isConnected) return;
                video.requestVideoFrameCallback(observe);
                if (!video.srcObject || video.readyState < 2) return;
                ctx.drawImage(video, 0, 0, 16, 16);
                const pixels = ctx.getImageData(0, 0, 16, 16).data;
                let hash = 2166136261;
                for (const value of pixels) hash = Math.imul(hash ^ value, 16777619) >>> 0;
                probe.stream = video.srcObject;
                probe.frame = {
                    frames: metadata.presentedFrames,
                    time: metadata.mediaTime,
                    width: metadata.width,
                    height: metadata.height,
                    pixels: hash.toString(16),
                };
            };
            video.requestVideoFrameCallback(observe);
        }
        const probe = probes.get(video);
        return probe.stream === video.srcObject ? probe.frame : null;
    };
}

function readFrozenImage(canvas) {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 2166136261;
    let coloredPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) {
        const [red, green, blue, alpha] = [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
        if (alpha && (red || green || blue)) coloredPixels += 1;
        hash = Math.imul(hash ^ red ^ (green << 8) ^ (blue << 16) ^ (alpha << 24), 16777619) >>> 0;
    }
    return { pixels: hash.toString(16), coloredPixels };
}

async function progressing(page) {
    const beforeHandle = await page.waitForFunction(() => window.readVideoFrame(), undefined, { timeout: 25000 });
    const before = await beforeHandle.jsonValue();
    const afterHandle = await page.waitForFunction(previous => {
        const frame = window.readVideoFrame();
        return frame && frame.time > previous.time + 0.6 && frame.frames > previous.frames && frame;
    }, before, { timeout: 8000 });
    const after = await afterHandle.jsonValue();
    assert(after.frames > before.frames, JSON.stringify({ before, after }));
    assert.notEqual(after.pixels, before.pixels, 'The displayed video frame should change');
    return { before, after };
}

async function main() {
    await fs.mkdir(evidence, { recursive: true });
    const browser = await chromium.launch({
        channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL ?? 'chrome',
        headless: true,
        args: ['--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'],
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.addInitScript(installVideoProbe);
    const videoState = page.getByTestId('video-state');
    const waitForState = (state, timeout) => videoState.and(page.getByText(state, { exact: true })).waitFor({ timeout });
    const screenshot = file => page.locator('.video-tile').screenshot({ path: path.join(evidence, file) });
    const successfulWhep = id => page.waitForResponse(response =>
        response.url().endsWith(`/${id}/whep`) && response.request().method() === 'POST' && response.status() === 201,
        { timeout: 25000 });
    const control = async (route, data) => {
        const response = await page.request.post(`${backend}/${route}`, { data });
        assert(response.ok(), await response.text());
        return response.json();
    };
    const selectedDrone = async (index, cause) => {
        const id = `drone-${index}`;
        const [whep] = await Promise.all([successfulWhep(id), cause()]);
        const frames = await progressing(page);
        assert.match(await page.locator('.video-header').innerText(), new RegExp(`Drone ${index}\\b`));
        assert.equal(await videoState.innerText(), 'live');
        return { id, whep: whep.url(), status: whep.status(), ...frames };
    };

    try {
        const browserVersion = browser.version();
        const [whep] = await Promise.all([successfulWhep('drone-1'), page.goto(cockpit, { waitUntil: 'domcontentloaded' })]);
        results.push({ check: 'initial playback', browserVersion, url: whep.url(), status: whep.status(), ...await progressing(page) });
        await screenshot('drone-1.png');

        for (const index of [2, 3, 4]) {
            results.push({ check: 'select drone', ...await selectedDrone(index, () => page.getByTestId(`device-row-drone-${index}`).click()) });
            await screenshot(`drone-${index}.png`);
        }
        results.push({ check: 'switch back to drone 1', ...await selectedDrone(1, () => page.getByTestId('device-row-drone-1').click()) });

        const started = Date.now();
        const fault = await control('fault', { kind: 'video-freeze', deviceId: 'drone-1', seconds: 12 });
        assert.equal(fault.faults[0].kind, 'video-freeze');
        await waitForState('reconnecting', 10000);
        const frozenFrame = page.locator('.video-freeze-frame');
        await frozenFrame.waitFor({ state: 'visible' });
        const frozenBefore = await frozenFrame.evaluate(readFrozenImage);
        await page.waitForTimeout(1100);
        const frozenAfter = await frozenFrame.evaluate(readFrozenImage);
        assert(frozenBefore.coloredPixels > 0, 'The captured aerial image should remain visible instead of black');
        assert.deepEqual(frozenBefore, frozenAfter, 'The displayed image should hold during the freeze');
        assert.equal(await videoState.innerText(), 'reconnecting');
        results.push({ check: 'freeze', frozenBefore, frozenAfter, unchangedForMs: 1100 });
        await screenshot('drone-1-freeze.png');
        const recovery = await successfulWhep('drone-1');
        const recovered = await progressing(page);
        await waitForState('live', 5000);
        assert.equal(await frozenFrame.isVisible(), false);
        assert(Date.now() - started >= 11500, 'Expected recovery after the configured fault duration');
        results.push({ check: 'automatic recovery', status: recovery.status(), elapsedMs: Date.now() - started, ...recovered });
        await screenshot('drone-1-recovered.png');

        await control('video', { action: 'stop', deviceId: 'drone-1' });
        await waitForState('off', 5000);
        assert.equal(await page.locator('video[data-testid="video-player"]').count(), 0);
        results.push({ check: 'video off', label: await videoState.innerText() });
        await screenshot('drone-1-off.png');
        results.push({ check: 'video back on', ...await selectedDrone(1, () => control('video', { action: 'start', deviceId: 'drone-1' })) });
        console.log(JSON.stringify(results, null, 2));
    } catch (error) {
        await page.screenshot({ path: path.join(evidence, 'failure.png') }).catch(() => {});
        throw error;
    } finally {
        await fs.writeFile(path.join(evidence, 'browser-results.json'), JSON.stringify(results, null, 2));
        await browser.close();
    }
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
