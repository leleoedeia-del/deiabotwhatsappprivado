// Global variables
let socket;
let contactData = [];
let availablePhases = [];
let selectedProfileForResume = null;

// Initialize
document.addEventListener('DOMContentLoaded', function() {
    initializeSocket();
    loadSessions();
    updateUserInfo();
    
    // Poll for updates every 3 seconds
    setInterval(() => {
        loadSessions();
        updateUserInfo();
    }, 3000);
});

function initializeSocket() {
    socket = io();
    
    socket.on('sessions', (data) => {
        renderSessions(data.sessions, data.activeProfile);
    });
    
    socket.on('session-update', (data) => {
        updateSessionInUI(data);
        if (data.qr) {
            showQRModal(data.qr);
        }
    });
    
    socket.on('progress', (data) => {
        updateProgress(data.sent, data.total);
    });
    
    socket.on('account-banned', (data) => {
        showBanModal(data);
    });
}

async function loadSessions() {
    try {
        const response = await fetch('/sessions');
        const data = await response.json();
        if (data.success) {
            renderSessions(data.sessions, data.activeProfile);
        }
    } catch (error) {
        console.error('Error loading sessions:', error);
    }
}

async function updateUserInfo() {
    try {
        const response = await fetch('/session-info');
        const data = await response.json();
        
        const userInfo = document.getElementById('userInfo');
        if (data.loggedIn) {
            document.getElementById('userName').textContent = data.userName || 'WhatsApp User';
            document.getElementById('userProfile').textContent = data.profile;
            if (data.profilePic) {
                document.getElementById('userAvatar').src = data.profilePic;
            }
            userInfo.style.display = 'flex';
        } else {
            userInfo.style.display = 'none';
        }
    } catch (error) {
        console.error('Error updating user info:', error);
    }
}

function renderSessions(sessions, activeProfile) {
    const grid = document.getElementById('sessionsGrid');
    grid.innerHTML = '';
    
    sessions.forEach(session => {
        const card = document.createElement('div');
        card.className = `session-card ${session.active ? 'active' : ''}`;
        
        const statusClass = getStatusClass(session.status);
        const statusText = getStatusText(session.status, session.isLoggedIn);
        
        card.innerHTML = `
            <div>
                <strong>${session.profile}</strong>
                <span class="session-status ${statusClass}">${statusText}</span>
            </div>
            <div class="session-actions">
                ${session.isLoggedIn ? 
                    `<button class="btn btn-secondary" onclick="selectProfile('${session.profile}')">Ativar</button>
                     <button class="btn btn-secondary" onclick="signoutProfile('${session.profile}')">Deslogar</button>` :
                    `<button class="btn btn-primary" onclick="startProfile('${session.profile}')">Entrar</button>`
                }
                <button class="btn btn-danger" onclick="removeProfile('${session.profile}')">Remover</button>
            </div>
        `;
        
        grid.appendChild(card);
    });
}

function getStatusClass(status) {
    switch (status) {
        case 'CONNECTED': return 'status-connected';
        case 'WAITING_QR':
        case 'WAITING_QR_OR_STUCK': return 'status-waiting';
        case 'DISCONNECTED': return 'status-disconnected';
        default: return 'status-initializing';
    }
}

function getStatusText(status, isLoggedIn) {
    if (isLoggedIn) return 'Conectado';
    switch (status) {
        case 'WAITING_QR': return 'Aguardando QR';
        case 'WAITING_QR_OR_STUCK': return 'QR ou Travado';
        case 'INITIALIZING': return 'Inicializando';
        case 'DISCONNECTED': return 'Desconectado';
        default: return status;
    }
}

function updateSessionInUI(sessionData) {
    // This will be handled by the periodic refresh
    // but we can add immediate UI updates here if needed
}

async function addNewAccount() {
    const profile = prompt('Nome do perfil:');
    if (!profile) return;
    
    try {
        const response = await fetch('/sessions/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile })
        });
        
        const data = await response.json();
        if (data.success && data.qr) {
            showQRModal(data.qr);
        } else if (!data.success) {
            alert('Erro: ' + data.error);
        }
    } catch (error) {
        alert('Erro ao criar conta: ' + error.message);
    }
}

async function startProfile(profile) {
    try {
        const response = await fetch('/sessions/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profile })
        });
        
        const data = await response.json();
        if (data.qr) {
            showQRModal(data.qr);
        }
    } catch (error) {
        alert('Erro ao iniciar perfil: ' + error.message);
    }
}

async function selectProfile(profile) {
    try {
        await fetch(`/sessions/${profile}/select`, { method: 'POST' });
        loadSessions();
        updateUserInfo();
    } catch (error) {
        alert('Erro ao selecionar perfil: ' + error.message);
    }
}

async function signoutProfile(profile) {
    try {
        await fetch(`/sessions/${profile}/signout`, { method: 'POST' });
        loadSessions();
    } catch (error) {
        alert('Erro ao deslogar perfil: ' + error.message);
    }
}

async function removeProfile(profile) {
    if (!confirm(`Remover perfil ${profile}? Isso apagará todos os tokens salvos.`)) return;
    
    try {
        await fetch(`/sessions/${profile}/remove`, { method: 'POST' });
        loadSessions();
    } catch (error) {
        alert('Erro ao remover perfil: ' + error.message);
    }
}

function showQRModal(qrCode) {
    document.getElementById('qrImage').src = qrCode;
    document.getElementById('qrModal').style.display = 'block';
}

function closeQRModal() {
    document.getElementById('qrModal').style.display = 'none';
    // Cancel the session attempt
    // This would need the current profile context
}

async function handleFileUpload() {
    const fileInput = document.getElementById('fileInput');
    const file = fileInput.files[0];
    
    if (!file) return;
    
    const formData = new FormData();
    formData.append('file', file);
    
    try {
        const response = await fetch('/upload', {
            method: 'POST',
            body: formData
        });
        
        const data = await response.json();
        
        if (data.success) {
            contactData = data.data;
            displayUploadResults(data);
            updateSendButton();
        } else {
            alert('Erro no upload: ' + data.error);
        }
    } catch (error) {
        alert('Erro no upload: ' + error.message);
    }
}

function displayUploadResults(data) {
    document.getElementById('validCount').textContent = data.data.length;
    document.getElementById('invalidCount').textContent = data.invalidContacts.length;
    
    const resultsDiv = document.getElementById('uploadResults');
    resultsDiv.classList.remove('hidden');
    
    // Show invalid contacts if any
    if (data.invalidContacts.length > 0) {
        const invalidList = document.getElementById('invalidContactsList');
        invalidList.innerHTML = data.invalidContacts.map(contact => 
            `<div class="contact-item">
                <strong>${contact.nome}</strong>
                <div class="invalid-contact">${contact.numeroOriginal}</div>
            </div>`
        ).join('');
        invalidList.classList.remove('hidden');
    }
    
    // Extract and show phases
    const phases = [...new Set(data.data.map(contact => contact.fase).filter(Boolean))];
    if (phases.length > 0) {
        availablePhases = phases;
        const phaseFilters = document.getElementById('phaseFilters');
        const checkboxContainer = document.getElementById('phaseCheckboxes');
        
        checkboxContainer.innerHTML = phases.map(phase => 
            `<div class="checkbox-item">
                <input type="checkbox" id="phase_${phase}" value="${phase}" checked>
                <label for="phase_${phase}">${phase}</label>
            </div>`
        ).join('');
        
        phaseFilters.classList.remove('hidden');
    }
}

function updateSendButton() {
    const sendBtn = document.getElementById('sendBtn');
    const reportBtn = document.getElementById('reportBtn');
    const hasData = contactData.length > 0;
    const hasActiveSession = document.querySelector('.session-card.active .status-connected');
    
    sendBtn.disabled = !hasData || !hasActiveSession;
    reportBtn.disabled = !hasData;
}

async function startSending() {
    const greeting = document.getElementById('greeting').value.trim();
    const message = document.getElementById('message').value.trim();
    const minInterval = document.getElementById('minInterval').value;
    const maxInterval = document.getElementById('maxInterval').value;
    const mediaFile = document.getElementById('mediaFile').files[0];
    const sendSeparate = document.getElementById('sendSeparate').checked;
    
    if (!greeting || !message) {
        alert('Saudação e mensagem são obrigatórios');
        return;
    }
    
    // Get selected phases
    const selectedFases = [];
    document.querySelectorAll('#phaseCheckboxes input:checked').forEach(checkbox => {
        selectedFases.push(checkbox.value);
    });
    
    const formData = new FormData();
    formData.append('greeting', greeting);
    formData.append('message', message);
    formData.append('minInterval', minInterval);
    formData.append('maxInterval', maxInterval);
    formData.append('data', JSON.stringify(contactData));
    formData.append('selectedFases', JSON.stringify(selectedFases));
    formData.append('sendSeparate', sendSeparate.toString());
    
    if (mediaFile) {
        formData.append('mediaFile', mediaFile);
    }
    
    try {
        const response = await fetch('/send', {
            method: 'POST',
            body: formData
        });
        
        const data = await response.json();
        
        if (data.success) {
            document.getElementById('sendBtn').disabled = true;
            document.getElementById('stopBtn').disabled = false;
            document.getElementById('sendingProgress').classList.remove('hidden');
        } else {
            alert('Erro no envio: ' + data.error);
        }
    } catch (error) {
        alert('Erro no envio: ' + error.message);
    }
}

async function stopSending() {
    try {
        const response = await fetch('/stop', { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            document.getElementById('sendBtn').disabled = false;
            document.getElementById('stopBtn').disabled = true;
            alert(`Envio parado. Enviadas: ${data.lastSentCount}/${data.lastTotalToSend}`);
        }
    } catch (error) {
        alert('Erro ao parar envio: ' + error.message);
    }
}

function updateProgress(sent, total) {
    const progressFill = document.getElementById('progressFill');
    const progressText = document.getElementById('progressText');
    const timeEstimate = document.getElementById('timeEstimate');
    
    const percentage = (sent / total) * 100;
    progressFill.style.width = percentage + '%';
    progressText.textContent = `Enviadas ${sent}/${total}`;
    
    // Calculate time estimate
    if (sent > 0) {
        const avgInterval = (parseInt(document.getElementById('minInterval').value) + parseInt(document.getElementById('maxInterval').value)) / 2;
        const remaining = total - sent;
        const estimatedSeconds = remaining * avgInterval;
        const minutes = Math.floor(estimatedSeconds / 60);
        const seconds = estimatedSeconds % 60;
        timeEstimate.textContent = `Tempo estimado restante: ${minutes}m ${seconds}s`;
    }
    
    // Enable report button when sending is complete
    if (sent === total) {
        document.getElementById('reportBtn').disabled = false;
        document.getElementById('sendBtn').disabled = false;
        document.getElementById('stopBtn').disabled = true;
    }
}

async function sendTestMessage() {
    const testNumber = document.getElementById('testNumber').value.trim();
    const testMessage = document.getElementById('testMessage').value.trim();
    
    if (!testNumber || !testMessage) {
        alert('Número e mensagem são obrigatórios');
        return;
    }
    
    const formattedNumber = formatNumber(testNumber);
    if (!formattedNumber) {
        alert('Número inválido');
        return;
    }
    
    try {
        const response = await fetch('/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                greeting: 'Teste:',
                message: testMessage,
                minInterval: 2,
                maxInterval: 2,
                data: [{ nome: 'Teste', numero: formattedNumber }]
            })
        });
        
        const data = await response.json();
        
        if (data.success) {
            alert('Mensagem de teste enviada!');
        } else {
            alert('Erro no teste: ' + data.error);
        }
    } catch (error) {
        alert('Erro no teste: ' + error.message);
    }
}

function formatNumber(input) {
    if (!input) return null;
    
    const cleaned = input.replace(/\D/g, '');
    if (cleaned.length >= 10 && cleaned.length <= 15) {
        return `${cleaned}@c.us`;
    }
    
    return null;
}

async function generateReport() {
    try {
        const response = await fetch('/report', { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            showReportModal(data.report);
        } else {
            alert('Erro ao gerar relatório: ' + data.error);
        }
    } catch (error) {
        alert('Erro ao gerar relatório: ' + error.message);
    }
}

function showReportModal(report) {
    const content = document.getElementById('reportContent');
    const timeMinutes = Math.floor(report.timeElapsed / 60);
    const timeSeconds = report.timeElapsed % 60;
    
    content.innerHTML = `
        <div class="stats">
            <div class="stat-item">
                <div class="stat-value">${report.sentCount}</div>
                <div class="stat-label">Enviadas</div>
            </div>
            <div class="stat-item">
                <div class="stat-value">${report.respondedCount}</div>
                <div class="stat-label">Responderam</div>
            </div>
            <div class="stat-item">
                <div class="stat-value">${report.validCount}</div>
                <div class="stat-label">Válidos</div>
            </div>
            <div class="stat-item">
                <div class="stat-value">${report.invalidCount}</div>
                <div class="stat-label">Inválidos</div>
            </div>
        </div>
        <div style="margin-top: 16px;">
            <p><strong>Arquivo base:</strong> ${report.baseFileName}</p>
            <p><strong>Fases selecionadas:</strong> ${report.selectedFases.join(', ') || 'Todas'}</p>
            <p><strong>Tempo total:</strong> ${timeMinutes}m ${timeSeconds}s</p>
            <p><strong>Taxa de resposta:</strong> ${((report.respondedCount / report.sentCount) * 100).toFixed(1)}%</p>
        </div>
    `;
    
    document.getElementById('reportModal').style.display = 'block';
}

function closeReportModal() {
    document.getElementById('reportModal').style.display = 'none';
}

function showBanModal(banData) {
    // Get available logged in profiles
    fetch('/sessions')
        .then(response => response.json())
        .then(data => {
            const loggedInProfiles = data.sessions.filter(s => s.isLoggedIn && s.profile !== banData.profile);
            
            const availableDiv = document.getElementById('availableProfiles');
            if (loggedInProfiles.length === 0) {
                availableDiv.innerHTML = '<p>Nenhuma conta logada disponível para continuar.</p>';
            } else {
                availableDiv.innerHTML = loggedInProfiles.map(profile => 
                    `<div class="checkbox-item">
                        <input type="radio" name="resumeProfile" value="${profile.profile}" id="resume_${profile.profile}">
                        <label for="resume_${profile.profile}">${profile.profile}</label>
                    </div>`
                ).join('');
            }
            
            document.getElementById('banModal').style.display = 'block';
        });
}

function closeBanModal() {
    document.getElementById('banModal').style.display = 'none';
}

async function resumeWithSelectedProfile() {
    const selected = document.querySelector('input[name="resumeProfile"]:checked');
    if (!selected) {
        alert('Selecione um perfil para continuar');
        return;
    }
    
    try {
        // Select the profile first
        await fetch(`/sessions/${selected.value}/select`, { method: 'POST' });
        
        // Resume sending
        const response = await fetch('/resume', { method: 'POST' });
        const data = await response.json();
        
        if (data.success) {
            closeBanModal();
            document.getElementById('sendBtn').disabled = true;
            document.getElementById('stopBtn').disabled = false;
        } else {
            alert('Erro ao retomar: ' + data.error);
        }
    } catch (error) {
        alert('Erro ao retomar: ' + error.message);
    }
}

// Update send button state periodically
setInterval(updateSendButton, 1000);