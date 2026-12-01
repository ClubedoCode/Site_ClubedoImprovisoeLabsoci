const { Readable } = require('node:stream');
const { google } = require('googleapis');

let driveClient;
const pastasPorCaminho = new Map();
const MESES = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

function obterDrive() {
    const obrigatorias = [
        'GOOGLE_CLIENT_ID',
        'GOOGLE_CLIENT_SECRET',
        'GOOGLE_REFRESH_TOKEN',
        'GOOGLE_DRIVE_FOLDER_ID',
    ];
    const ausentes = obrigatorias.filter((nome) => !process.env[nome]);
    if (ausentes.length) {
        throw new Error(`Configuração do Google Drive incompleta: ${ausentes.join(', ')}`);
    }

    if (!driveClient) {
        const auth = new google.auth.OAuth2(
            process.env.GOOGLE_CLIENT_ID,
            process.env.GOOGLE_CLIENT_SECRET
        );
        auth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
        driveClient = google.drive({ version: 'v3', auth });
    }
    return driveClient;
}

async function obterOuCriarPasta(drive, pastaPaiId, nome) {
    const chave = `${pastaPaiId}:${nome}`;
    if (!pastasPorCaminho.has(chave)) {
        const pastaPromise = (async () => {
            const nomeEscapado = nome.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const { data } = await drive.files.list({
                q: `'${pastaPaiId}' in parents and name = '${nomeEscapado}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
                pageSize: 1,
                fields: 'files(id)',
            });
            if (data.files?.[0]?.id) return data.files[0].id;

            const { data: pasta } = await drive.files.create({
                requestBody: {
                    name: nome,
                    mimeType: 'application/vnd.google-apps.folder',
                    parents: [pastaPaiId],
                },
                fields: 'id',
            });
            if (!pasta.id) throw new Error('O Google Drive não retornou o ID da pasta.');
            return pasta.id;
        })();
        pastasPorCaminho.set(chave, pastaPromise);
        pastaPromise.catch(() => pastasPorCaminho.delete(chave));
    }
    return pastasPorCaminho.get(chave);
}

async function obterPastaDestino(drive, tipo, evento) {
    const pastaRaizId = process.env.GOOGLE_DRIVE_FOLDER_ID;
    if (tipo === 'membros') {
        return obterOuCriarPasta(drive, pastaRaizId, 'Membros');
    }
    if (tipo !== 'eventos' || !evento ||
        typeof evento.nome !== 'string' || !evento.nome.trim() ||
        typeof evento.data !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(evento.data)) {
        throw new Error('Nome ou data inválida para organizar a foto do evento.');
    }

    const [, ano, numeroMes] = evento.data.match(/^(\d{4})-(\d{2})-\d{2}$/);
    const mes = MESES[Number(numeroMes) - 1];
    if (!mes) throw new Error('Mês inválido para organizar a foto do evento.');
    const pastaAnoId = await obterOuCriarPasta(drive, pastaRaizId, ano);
    const pastaMesId = await obterOuCriarPasta(drive, pastaAnoId, mes);
    return obterOuCriarPasta(drive, pastaMesId, evento.nome.trim());
}

async function enviarFoto(buffer, nomeArquivo, { tipo, evento } = {}) {
    const drive = obterDrive();
    const pastaId = await obterPastaDestino(drive, tipo, evento);
    const { data } = await drive.files.create({
        requestBody: {
            name: nomeArquivo,
            mimeType: 'image/webp',
            parents: [pastaId],
        },
        media: {
            mimeType: 'image/webp',
            body: Readable.from(buffer),
        },
        fields: 'id',
    });
    if (!data.id) throw new Error('O Google Drive não retornou o ID da imagem.');
    return data.id;
}

async function transmitirFoto(fileId) {
    const response = await obterDrive().files.get(
        { fileId, alt: 'media' },
        { responseType: 'stream' }
    );
    return response.data;
}

async function excluirFoto(fileId) {
    await obterDrive().files.delete({ fileId });
}

async function renomearPasta(nome) {
    const drive = obterDrive();
    const fileId = process.env.GOOGLE_DRIVE_FOLDER_ID;
    const { data: pasta } = await drive.files.get({
        fileId,
        fields: 'id,mimeType',
    });
    if (pasta.mimeType !== 'application/vnd.google-apps.folder') {
        throw new Error('GOOGLE_DRIVE_FOLDER_ID não aponta para uma pasta.');
    }

    await drive.files.update({
        fileId,
        requestBody: { name: nome },
        fields: 'id,name',
    });
}

module.exports = { enviarFoto, transmitirFoto, excluirFoto, renomearPasta };
