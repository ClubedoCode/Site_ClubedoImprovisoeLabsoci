const { Readable } = require('node:stream');
const { google } = require('googleapis');

let driveClient;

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

async function enviarFoto(buffer, nomeArquivo) {
    const { data } = await obterDrive().files.create({
        requestBody: {
            name: nomeArquivo,
            mimeType: 'image/webp',
            parents: [process.env.GOOGLE_DRIVE_FOLDER_ID],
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
