import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { register } from 'node:module';
import { once } from 'node:events';

// This executable owns an isolated replica set; never reads the project's .env.
const directory = await mkdtemp(path.join(tmpdir(), 'hetnaz-tests-'));
process.chdir(directory);
Object.assign(process.env, {
    NODE_ENV: process.env.TEST_NODE_ENV || 'test', JWT_SECRET: 'hetnaz-local-tests-only', FRONTEND_URL: 'http://127.0.0.1:4174',
    CLOUDINARY_CLOUD_NAME: 'test', CLOUDINARY_API_KEY: 'test', CLOUDINARY_API_SECRET: 'test',
    FIREBASE_SERVICE_ACCOUNT_PATH: '', FIREBASE_SERVICE_ACCOUNT: '', SMS_HUB_API_KEY: '',
    OPENAI_API_KEY: '', GROQ_API_KEY: '', GEMINI_API_KEY: '',
    AI_AWAY_REPLY_MIN_SECONDS: '0', AI_AWAY_REPLY_MAX_SECONDS: '0',
});
const portProbe = net.createServer();
portProbe.listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const mongoPort = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const mongo = spawn(process.env.MONGOD_BINARY || 'mongod', [
    '--dbpath', directory, '--port', String(mongoPort), '--bind_ip', '127.0.0.1',
    '--replSet', 'hetnaz_test', '--quiet', '--logpath', path.join(directory, 'mongo.log'),
], { stdio: 'ignore' });
const { default: mongoose } = await import('../node_modules/mongoose/index.js');
const uri = `mongodb://127.0.0.1:${mongoPort}`;
let server;
let io;
let closing = false;
async function cleanup() {
    if (closing) return;
    closing = true;
    if (io) await new Promise(resolve => io.close(resolve));
    else if (server) await new Promise(resolve => server.close(resolve));
    await mongoose.disconnect();
    mongo.kill('SIGTERM');
    await once(mongo, 'exit').catch(() => {});
    await rm(directory, { recursive: true, force: true });
}
process.on('SIGTERM', () => cleanup().then(() => process.exit()));
process.on('SIGINT', () => cleanup().then(() => process.exit()));
try {
    let client;
    for (let i = 0; i < 100; i++) {
        try {
            client = await mongoose.mongo.MongoClient.connect(`${uri}/?directConnection=true`, { serverSelectionTimeoutMS: 300 });
            break;
        } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    if (!client) throw new Error('Local MongoDB did not start');
    await client.db('admin').command({ replSetInitiate: { _id: 'hetnaz_test', members: [{ _id: 0, host: `127.0.0.1:${mongoPort}` }] } });
    await client.close();
    await mongoose.connect(`${uri}/hetnaz_test?replicaSet=hetnaz_test`, { serverSelectionTimeoutMS: 15000 });
    process.env.MONGODB_URI = `${uri}/hetnaz_test?replicaSet=hetnaz_test`;
    process.env.PORT = process.env.TEST_API_PORT || '5107';
    // Only the SMS boundary is replaced; HTTP routes, auth, services, MongoDB,
    // transactions, and middleware all execute their real implementations.
    register(new URL('./sms-loader.mjs', import.meta.url));
    const { default: app } = await import('../src/app.js');
    await import('../src/models/index.js');
    const { default: express } = await import('../node_modules/express/index.js');
    const testApp = express();
    testApp.use(express.json());
    const { default: User } = await import('../src/models/User.js');
    const { default: Otp } = await import('../src/models/Otp.js');
    const { default: PendingSignup } = await import('../src/models/PendingSignup.js');
    const { default: Transaction } = await import('../src/models/Transaction.js');
    const { default: AppSettings } = await import('../src/models/AppSettings.js');
    await Promise.all([User.init(), Otp.init(), PendingSignup.init(), Transaction.init()]);
    await AppSettings.getSettings();
    for (const [role, phoneNumber] of [['male', '919000000001'], ['female', '919000000002'], ['admin', '919000000003']]) {
        await User.create({ phoneNumber, role, approvalStatus: 'approved', isVerified: true, coinBalance: 1000,
            profile: { name: `Test ${role}`, age: 26, dateOfBirth: '2000-01-01', location: { city: 'Mumbai', coordinates: { type: 'Point', coordinates: [72.8777, 19.076] } } } });
    }
    const { default: AiPersona } = await import('../src/models/AiPersona.js');
    const companion = await User.create({
        phoneNumber: '919000000004', role: 'female', isAiCompanion: true,
        approvalStatus: 'approved', isVerified: true,
        profile: { name: 'Test AI', age: 26 },
    });
    await AiPersona.create({ userId: companion._id, languageStyle: 'english', replyDelayMinSeconds: 0, replyDelayMaxSeconds: 0 });
    // Loopback-only fixture inspection endpoints, never mounted by app.js/server.js.
    testApp.get('/__test/otp/:phone', async (req, res) => {
        const otp = await Otp.findOne({ phoneNumber: req.params.phone, type: 'login' });
        res.json({ otp: otp?.otp });
    });
    testApp.get('/__test/state/:phone', async (req, res) => {
        const user = await User.findOne({ phoneNumber: req.params.phone }).select('+legalConsent').lean();
        const pending = await PendingSignup.exists({ phoneNumber: req.params.phone });
        res.json({ user, pending: !!pending, messageDebits: user ? await Transaction.find({ userId: user._id, type: 'message_spent' }).lean() : [], bonuses: user ? await Transaction.countDocuments({ userId: user._id, type: 'bonus' }) : 0 });
    });
    testApp.post('/__test/ai-idle/:id', async (req, res) => {
        const { default: availability } = await import('../src/services/ai/aiAvailabilityService.js');
        await User.updateOne({ _id: req.params.id, isAiCompanion: true }, {
            $set: { isOnline: true, aiLastUserMessageAt: new Date(Date.now() - 5 * 60 * 1000), aiPresenceActiveUntil: new Date(Date.now() - 1) },
            $unset: { aiPresenceWakeAt: 1 },
        });
        await availability.tick();
        res.json({ user: await User.findById(req.params.id).lean() });
    });
    testApp.post('/__test/ai-cycle/:id', async (req, res) => {
        const { default: availability } = await import('../src/services/ai/aiAvailabilityService.js');
        await User.updateOne({ _id: req.params.id, isAiCompanion: true }, {
            $set: { aiPresenceNextAt: new Date(Date.now() - 1) },
            $unset: { aiLastUserMessageAt: 1, aiPresenceActiveUntil: 1, aiPresenceWakeAt: 1 },
        });
        await availability.tick();
        res.json({ user: await User.findById(req.params.id).lean() });
    });
    testApp.use(app);
    server = http.createServer(testApp);
    const { Server } = await import('../node_modules/socket.io/dist/index.js');
    const { setupSocketIO } = await import('../src/socket/index.js');
    io = new Server(server, { cors: { origin: 'http://127.0.0.1:4174', credentials: true } });
    setupSocketIO(io);
    app.set('io', io);
    const { default: aiService } = await import('../src/services/ai/aiCompanionService.js');
    aiService.setIO(io);
    server.listen(Number(process.env.TEST_API_PORT || 5107), '127.0.0.1');
    await once(server, 'listening');
    console.log(`TEST_API_READY http://127.0.0.1:${server.address().port}`);
} catch (error) {
    console.error(error);
    await cleanup();
    process.exit(1);
}
