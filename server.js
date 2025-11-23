const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const venom = require('venom-bot');
const multer = require('multer');
const XLSX = require('xlsx');
const fs = require('fs');
const path = require('path');

/**
 * >>> ADIÇÃO: importar puppeteer para usar o Chromium baixado automaticamente
 */
let puppeteerExecutable = null;
try {
  const puppeteer = require('puppeteer'); // usa o Chromium baixado sem sudo
  if (puppeteer && typeof puppeteer.executablePath === 'function') {
    const p = puppeteer.executablePath();
    if (p && fs.existsSync(p)) {
      puppeteerExecutable = p;
    }
  }
} catch (e) {
  // puppeteer não instalado ou não conseguiu resolver; seguimos com detecção local
}

/**
 * >>> ADIÇÃO: resolvedor de caminho do Chrome/Chromium sem sudo
 */
function resolveChromePath() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  if (puppeteerExecutable && fs.existsSync(puppeteerExecutable)) {
    return puppeteerExecutable; // prioriza o Chromium do puppeteer (sem sudo)
  }
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    // Windows
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch (_) {}
  }
  return null; // deixamos o venom/puppeteer tentar o default se nada encontrado
}

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// Constants
const MAX_SESSIONS = 5;
const TOKENS_DIR = './tokens';
const PORT = process.env.PORT || 3000;


// Ensure tokens directory exists
if (!fs.existsSync(TOKENS_DIR)) {
  fs.mkdirSync(TOKENS_DIR, { recursive: true });
}

// Global state
const sessions = new Map();
let activeProfile = null;
let activeSendJob = null;
let stopSending = false;
let lastSentCount = 0;
let lastTotalToSend = 0;
let currentReport = null;

// Middleware
app.use(express.json());
app.use(express.static('public'));
app.use('/uploads', express.static('uploads'));

// Multer configuration
const upload = multer({ dest: 'uploads/' });

// Utility functions
function formatNumber(input) {
  if (!input) return null;
  
  const numbers = input.toString().split(';');
  
  for (const num of numbers) {
    const cleaned = num.replace(/\D/g, '');
    if (cleaned.length >= 10 && cleaned.length <= 15) {
      return `${cleaned}@c.us`;
    }
  }
  
  return null;
}

function getRandomInterval(min, max) {
  const minSafe = Math.max(min, 2);
  const maxSafe = Math.max(max, minSafe);
  return Math.floor(Math.random() * (maxSafe - minSafe + 1)) + minSafe;
}

function getSavedProfiles() {
  try {
    const tokenDirs = fs.readdirSync(TOKENS_DIR, { withFileTypes: true })
      .filter(dirent => dirent.isDirectory())
      .map(dirent => dirent.name);
    return tokenDirs;
  } catch (error) {
    return [];
  }
}

function isBanError(error) {
  const banKeywords = ['bann', 'suspend', 'blocked', 'restricted', 'temporarily', 'violation'];
  const errorStr = error.toString().toLowerCase();
  return banKeywords.some(keyword => errorStr.includes(keyword));
}

// Session management
async function startSession(profile) {
  if (sessions.size >= MAX_SESSIONS) {
    throw new Error(`Maximum ${MAX_SESSIONS} sessions allowed`);
  }

  if (sessions.has(profile)) {
    const session = sessions.get(profile);
    if (session.status !== 'DISCONNECTED') {
      throw new Error('Session already exists');
    }
  }

  const sessionData = {
    client: null,
    status: 'INITIALIZING',
    qr: null,
    isLoggedIn: false,
    hostUserName: null,
    hostProfilePic: null,
    startedAt: new Date(),
    stuckTimer: null
  };

  sessions.set(profile, sessionData);
  activeProfile = profile;

  try {
    // Set stuck timer
    sessionData.stuckTimer = setTimeout(() => {
      if (sessionData.status === 'WAITING_QR' || sessionData.status === 'INITIALIZING') {
        sessionData.status = 'WAITING_QR_OR_STUCK';
        io.emit('session-update', {
          profile,
          status: sessionData.status,
          loggedIn: sessionData.isLoggedIn
        });
      }
    }, 120000); // 2 minutes

    /**
     * >>> ALTERAÇÃO: opções do venom.create para corrigir headless/WS endpoint
     * - headless: 'new' conforme recomendação do próprio Puppeteer
     * - executablePath resolvido automaticamente (Chromium do puppeteer ou Chrome do SO)
     * - flags essenciais p/ VPS/containers sem sudo (/dev/shm pequeno, sandbox off)
     */
    const chromePath = resolveChromePath();

    const client = await venom.create({
      session: profile,
      multidevice: true,
      folderNameToken: 'tokens',

      // Crucial em Puppeteer 20/21/22+
      headless: 'new',

      // Se conseguirmos resolver um binário, passamos aqui. Caso contrário, deixamos undefined.
      executablePath: chromePath || undefined,

      // Increase timeout to 60 seconds to prevent timeout errors
      browserTimeout: 60000,

      // Flags robustas para ambientes sem privilégios/sandbox
      browserArgs: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-zygote',
        '--no-first-run',
        '--lang=pt-BR,pt',
        '--window-size=1280,800'
      ],

      // Evita flood no terminal; QR vai via socket
      logQR: false
    }, 
    (base64Qr) => {
      sessionData.qr = base64Qr;
      sessionData.status = 'WAITING_QR';
      io.emit('session-update', {
        profile,
        status: sessionData.status,
        loggedIn: sessionData.isLoggedIn,
        qr: base64Qr
      });
    },
    (statusSession) => {
      sessionData.status = statusSession;
      
      if (statusSession === 'CONNECTED') {
        sessionData.isLoggedIn = true;
        clearTimeout(sessionData.stuckTimer);
        
        // Get host info
        client.getHostNumber().then(hostNumber => {
          sessionData.hostUserName = hostNumber;
        }).catch(() => {});
        
        client.getProfilePicUrl().then(profilePic => {
          sessionData.hostProfilePic = profilePic;
        }).catch(() => {});
      }
      
      io.emit('session-update', {
        profile,
        status: sessionData.status,
        loggedIn: sessionData.isLoggedIn,
        hostUserName: sessionData.hostUserName,
        hostProfilePic: sessionData.hostProfilePic
      });
    });

    sessionData.client = client;

    // Handle state changes
    client.onStateChange((state) => {
      sessionData.status = state;
      if (state === 'CONNECTED') {
        sessionData.isLoggedIn = true;
        clearTimeout(sessionData.stuckTimer);
      }
      
      io.emit('session-update', {
        profile,
        status: sessionData.status,
        loggedIn: sessionData.isLoggedIn
      });
    });

    // Handle errors and ban detection
    client.onStreamChange((state) => {
      if (isBanError(state)) {
        handleAccountBan(profile);
      }
    });

    return sessionData;
  } catch (error) {
    sessions.delete(profile);
    if (isBanError(error)) {
      handleAccountBan(profile);
    }
    throw error;
  }
}

function handleAccountBan(profile) {
  const session = sessions.get(profile);
  if (session) {
    if (session.client) {
      session.client.close();
    }
    sessions.delete(profile);
  }

  // Remove tokens
  const tokenPath = path.join(TOKENS_DIR, profile);
  if (fs.existsSync(tokenPath)) {
    fs.rmSync(tokenPath, { recursive: true, force: true });
  }

  // Pause active job if this profile was being used
  if (activeSendJob && activeSendJob.profile === profile) {
    activeSendJob.pausedDueToBan = true;
  }

  io.emit('account-banned', { profile, reason: 'Account banned or suspended' });
}

function selectActive(profile) {
  activeProfile = profile;
}

function cancelSession(profile) {
  const session = sessions.get(profile);
  if (session && session.client) {
    session.client.close();
    sessions.delete(profile);
  }
}

function signoutSession(profile) {
  const session = sessions.get(profile);
  if (session && session.client) {
    session.client.close();
    session.status = 'DISCONNECTED';
    session.isLoggedIn = false;
  }
}

function removeSession(profile) {
  const session = sessions.get(profile);
  if (session && session.client) {
    session.client.close();
  }
  sessions.delete(profile);
  
  // Remove tokens
  const tokenPath = path.join(TOKENS_DIR, profile);
  if (fs.existsSync(tokenPath)) {
    fs.rmSync(tokenPath, { recursive: true, force: true });
  }
}

// Routes
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Sessions API
app.get('/sessions', (req, res) => {
  const savedProfiles = getSavedProfiles();
  const sessionsList = [];

  // Add active sessions
  for (const [profile, session] of sessions) {
    sessionsList.push({
      profile,
      status: session.status,
      isLoggedIn: session.isLoggedIn,
      active: profile === activeProfile,
      saved: true
    });
  }

  // Add saved profiles not currently active
  for (const profile of savedProfiles) {
    if (!sessions.has(profile)) {
      sessionsList.push({
        profile,
        status: 'DISCONNECTED',
        isLoggedIn: false,
        active: false,
        saved: true
      });
    }
  }

  res.json({
    success: true,
    sessions: sessionsList,
    activeProfile
  });
});

app.post('/sessions/start', async (req, res) => {
  try {
    const { profile } = req.body;
    if (!profile) {
      return res.status(400).json({ success: false, error: 'Profile required' });
    }

    const session = await startSession(profile);
    res.json({
      success: true,
      qr: session.qr,
      status: session.status
    });
  } catch (error) {
    res.status(400).json({ success: false, error: error.message });
  }
});

app.get('/sessions/:profile/qr', (req, res) => {
  const { profile } = req.params;
  const session = sessions.get(profile);
  
  if (!session) {
    return res.json({ loggedIn: false, qr: null, status: 'DISCONNECTED' });
  }

  res.json({
    loggedIn: session.isLoggedIn,
    qr: session.qr,
    status: session.status
  });
});

app.post('/sessions/:profile/cancel', (req, res) => {
  const { profile } = req.params;
  cancelSession(profile);
  res.json({ success: true });
});

app.post('/sessions/:profile/select', (req, res) => {
  const { profile } = req.params;
  selectActive(profile);
  res.json({ success: true });
});

app.post('/sessions/:profile/signout', (req, res) => {
  const { profile } = req.params;
  signoutSession(profile);
  res.json({ success: true });
});

app.post('/sessions/:profile/remove', (req, res) => {
  const { profile } = req.params;
  removeSession(profile);
  res.json({ success: true });
});

app.get('/session-info', (req, res) => {
  if (!activeProfile) {
    return res.json({ loggedIn: false });
  }

  const session = sessions.get(activeProfile);
  if (!session || !session.isLoggedIn) {
    return res.json({ loggedIn: false });
  }

  res.json({
    loggedIn: true,
    userName: session.hostUserName,
    profilePic: session.hostProfilePic,
    profile: activeProfile
  });
});

// Upload and contact processing
app.post('/upload', upload.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No file uploaded' });
    }

    const workbook = XLSX.readFile(req.file.path);
    const sheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[sheetName];
    const jsonData = XLSX.utils.sheet_to_json(worksheet);

    // Column mapping
    const nomeHeaders = ['nome', 'NOME', 'contato', 'CONTATO', , 'Nome', 'Contato', 'Telefone'];
    const numeroHeaders = ['numero', 'NUMERO', 'contato', 'CONTATO', 'telefone', 'TELEFONE', 'celular', 'CELULAR', 'Numero', 'Contato', 'Telefone', 'Celular'];
    const faseHeaders = ['fase', 'FASE', 'Fase'];

    const data = [];
    const invalidContacts = [];

    for (const row of jsonData) {
      let nome = null;
      let numero = null;
      let fase = null;

      // Find nome
      for (const header of nomeHeaders) {
        if (header && row[header]) {
          nome = row[header];
          break;
        }
      }

      // Find numero
      for (const header of numeroHeaders) {
        if (header && row[header]) {
          numero = formatNumber(row[header]);
          break;
        }
      }

      // Find fase
      for (const header of faseHeaders) {
        if (header && row[header]) {
          fase = row[header];
          break;
        }
      }

      if (numero) {
        data.push({ nome: nome || '', numero, fase: fase || '' });
      } else {
        invalidContacts.push({
          nome: nome || '',
          numeroOriginal: Object.values(row).join(' | ')
        });
      }
    }

    // Cleanup uploaded file
    fs.unlinkSync(req.file.path);

    res.json({
      success: true,
      data,
      invalidContacts
    });
  } catch (error) {
    // Cleanup on error
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ success: false, error: error.message });
  }
});

// Send messages
app.post('/send', upload.single('mediaFile'), async (req, res) => {
  try {
    if (!activeProfile) {
      return res.status(400).json({ success: false, error: 'No active profile selected' });
    }

    const session = sessions.get(activeProfile);
    if (!session || !session.isLoggedIn) {
      return res.status(400).json({ success: false, error: 'Active profile not logged in' });
    }

    const { greeting, message, minInterval, maxInterval, data, selectedFases, sendSeparate } = req.body;

    if (!greeting || !message) {
      return res.status(400).json({ success: false, error: 'Greeting and message are required' });
    }

    let contactData;
    try {
      contactData = typeof data === 'string' ? JSON.parse(data) : data;
    } catch (error) {
      return res.status(400).json({ success: false, error: 'Invalid contact data format' });
    }

    // Validate numbers
    const invalidNumbers = [];
    const validContacts = [];

    for (const contact of contactData) {
      if (!/^\d{10,15}@c\.us$/.test(contact.numero)) {
        invalidNumbers.push(contact.numero);
      } else {
        validContacts.push(contact);
      }
    }

    if (invalidNumbers.length > 0) {
      return res.status(400).json({
        success: false,
        error: 'Invalid numbers found',
        invalidNumbers
      });
    }

    // Filter by phases if specified
    let filteredContacts = validContacts;
    if (selectedFases) {
      const fases = typeof selectedFases === 'string' ? JSON.parse(selectedFases) : selectedFases;
      if (fases.length > 0) {
        filteredContacts = validContacts.filter(contact => 
          fases.includes(contact.fase)
        );
      }
    }

    // Setup job
    activeSendJob = {
      profile: activeProfile,
      data: filteredContacts,
      selectedFases: selectedFases ? (typeof selectedFases === 'string' ? JSON.parse(selectedFases) : selectedFases) : [],
      greeting,
      message,
      minInterval: Math.max(parseInt(minInterval) || 2, 2),
      maxInterval: Math.max(parseInt(maxInterval) || 5, 2),
      sendSeparate: sendSeparate === 'true',
      media: req.file ? {
        path: req.file.path,
        filename: req.file.originalname,
        mimetype: req.file.mimetype
      } : null,
      index: 0,
      pausedDueToBan: false
    };

    // Initialize report
    currentReport = {
      baseFileName: req.file ? req.file.originalname : 'contacts',
      invalidCount: invalidNumbers.length,
      validCount: validContacts.length,
      sentCount: 0,
      respondedCount: 0,
      selectedFases: activeSendJob.selectedFases,
      startTime: Date.now(),
      timeElapsed: 0,
      sentContacts: []
    };

    stopSending = false;
    lastSentCount = 0;
    lastTotalToSend = filteredContacts.length;

    // Start sending
    sendMessages();

    res.json({ success: true, message: 'Sending started' });
  } catch (error) {
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ success: false, error: error.message });
  }
});

async function sendMessages() {
  if (!activeSendJob || stopSending) return;

  const { profile, data, greeting, message, minInterval, maxInterval, sendSeparate, media } = activeSendJob;
  const session = sessions.get(profile);

  if (!session || !session.isLoggedIn) {
    return;
  }

  const client = session.client;

  for (let i = activeSendJob.index; i < data.length; i++) {
    if (stopSending || activeSendJob.pausedDueToBan) break;

    const contact = data[i];
    const personalizedMessage = `${greeting} ${message}`;

    try {
      if (!media) {
        // Text only
        await client.sendText(contact.numero, personalizedMessage);
      } else {
        if (sendSeparate) {
          // Send text first, then file separately
          await client.sendText(contact.numero, personalizedMessage);
          await client.sendFile(contact.numero, media.path, media.filename);
        } else {
          // Send file with caption
          await client.sendFile(contact.numero, media.path, media.filename, personalizedMessage);
        }
      }

      activeSendJob.index = i + 1;
      lastSentCount = i + 1;
      currentReport.sentCount = i + 1;
      currentReport.sentContacts.push(contact);

      io.emit('progress', { sent: i + 1, total: data.length });

      // Random delay between messages
      if (i < data.length - 1) {
        const delay = getRandomInterval(minInterval, maxInterval) * 1000;
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    } catch (error) {
      if (isBanError(error)) {
        handleAccountBan(profile);
        activeSendJob.pausedDueToBan = true;
        break;
      }
      console.error(`Error sending to ${contact.numero}:`, error);
    }
  }

  // Cleanup if completed
  if (activeSendJob.index >= data.length && !activeSendJob.pausedDueToBan) {
    if (media && fs.existsSync(media.path)) {
      fs.unlinkSync(media.path);
    }
    currentReport.timeElapsed = Date.now() - currentReport.startTime;
    activeSendJob = null;
  }
}

// Resume sending
app.post('/resume', async (req, res) => {
  try {
    if (!activeSendJob) {
      return res.status(400).json({ success: false, error: 'No job to resume' });
    }

    if (!activeProfile) {
      return res.status(400).json({ success: false, error: 'No active profile selected' });
    }

    const session = sessions.get(activeProfile);
    if (!session || !session.isLoggedIn) {
      return res.status(400).json({ success: false, error: 'Active profile not logged in' });
    }

    activeSendJob.profile = activeProfile;
    activeSendJob.pausedDueToBan = false;
    stopSending = false;

    // Resume with name insertion
    const { data, greeting, message, minInterval, maxInterval, sendSeparate, media } = activeSendJob;
    const client = session.client;

    for (let i = activeSendJob.index; i < data.length; i++) {
      if (stopSending || activeSendJob.pausedDueToBan) break;

      const contact = data[i];
      const personalizedMessage = `${greeting} ${contact.nome}. ${message}`;

      try {
        if (!media) {
          await client.sendText(contact.numero, personalizedMessage);
        } else {
          if (sendSeparate) {
            await client.sendText(contact.numero, personalizedMessage);
            await client.sendFile(contact.numero, media.path, media.filename);
          } else {
            await client.sendFile(contact.numero, media.path, media.filename, personalizedMessage);
          }
        }

        activeSendJob.index = i + 1;
        lastSentCount = i + 1;
        currentReport.sentCount = i + 1;
        currentReport.sentContacts.push(contact);

        io.emit('progress', { sent: i + 1, total: data.length });

        if (i < data.length - 1) {
          const delay = getRandomInterval(minInterval, maxInterval) * 1000;
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      } catch (error) {
        if (isBanError(error)) {
          handleAccountBan(activeProfile);
          activeSendJob.pausedDueToBan = true;
          return res.status(409).json({
            success: false,
            paused: true,
            reason: 'account_banned',
            remaining: data.length - i
          });
        }
        console.error(`Error sending to ${contact.numero}:`, error);
      }
    }

    // Cleanup if completed
    if (activeSendJob.index >= data.length) {
      if (media && fs.existsSync(media.path)) {
        fs.unlinkSync(media.path);
      }
      currentReport.timeElapsed = Date.now() - currentReport.startTime;
      activeSendJob = null;
    }

    res.json({ success: true, message: 'Sending resumed' });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Stop sending
app.post('/stop', (req, res) => {
  stopSending = true;
  res.json({
    success: true,
    lastSentCount,
    lastTotalToSend
  });
});

// Report
app.post('/report', async (req, res) => {
  try {
    if (!currentReport) {
      return res.status(400).json({ success: false, error: 'No report data available' });
    }

    if (!activeProfile) {
      return res.status(400).json({ success: false, error: 'No active profile' });
    }

    const session = sessions.get(activeProfile);
    if (!session || !session.isLoggedIn) {
      return res.status(400).json({ success: false, error: 'Active profile not logged in' });
    }

    const client = session.client;
    let respondedCount = 0;

    // Check responses for each sent contact
    for (const contact of currentReport.sentContacts) {
      try {
        const messages = await client.loadAndGetAllMessagesInChat(contact.numero, false, false);
        
        // Check if contact responded after we sent the message
        const hasResponse = messages.some(msg => 
          !msg.fromMe && (msg.timestamp * 1000) > currentReport.startTime
        );
        
        if (hasResponse) {
          respondedCount++;
        }
      } catch (error) {
        console.error(`Error checking messages for ${contact.numero}:`, error);
      }
    }

    currentReport.respondedCount = respondedCount;
    currentReport.timeElapsed = Date.now() - currentReport.startTime;

    res.json({
      success: true,
      report: {
        baseFileName: currentReport.baseFileName,
        invalidCount: currentReport.invalidCount,
        validCount: currentReport.validCount,
        sentCount: currentReport.sentCount,
        respondedCount: currentReport.respondedCount,
        selectedFases: currentReport.selectedFases,
        timeElapsed: Math.floor(currentReport.timeElapsed / 1000) // in seconds
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Socket.IO connection
io.on('connection', (socket) => {
  console.log('Client connected');
  
  // Send initial sessions data
  const savedProfiles = getSavedProfiles();
  const sessionsList = [];

  for (const [profile, session] of sessions) {
    sessionsList.push({
      profile,
      status: session.status,
      isLoggedIn: session.isLoggedIn,
      active: profile === activeProfile,
      saved: true
    });
  }

  for (const profile of savedProfiles) {
    if (!sessions.has(profile)) {
      sessionsList.push({
        profile,
        status: 'DISCONNECTED',
        isLoggedIn: false,
        active: false,
        saved: true
      });
    }
  }

  socket.emit('sessions', { sessions: sessionsList, activeProfile });

  socket.on('disconnect', () => {
    console.log('Client disconnected');
  });
});

// Start server
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
