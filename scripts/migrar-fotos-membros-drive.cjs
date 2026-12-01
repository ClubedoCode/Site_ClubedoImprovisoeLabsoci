const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const { pool } = require('../db.cjs');
const driveFotos = require('../googleDrive.cjs');

const raiz = path.resolve(__dirname, '..');
const pastaUploads = path.resolve(raiz, process.env.UPLOADS_DIR || 'uploads', 'membros');
const prefixoUrl = '/uploads/membros/';
const nomeValido = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.webp$/i;

async function migrar() {
    const { rows } = await pool.query(
        `SELECT foto_url, COUNT(*)::integer AS referencias
         FROM membros
         WHERE foto_url LIKE $1
         GROUP BY foto_url
         ORDER BY foto_url`,
        [`${prefixoUrl}%`]
    );
    if (!rows.length) {
        console.log('Nenhuma foto local de membro para migrar.');
        return;
    }

    for (const { foto_url: urlAntiga } of rows) {
        const nome = urlAntiga.slice(prefixoUrl.length);
        if (!nomeValido.test(nome)) {
            throw new Error(`Referência local de foto fora do formato esperado: ${urlAntiga}`);
        }

        const buffer = await fs.readFile(path.join(pastaUploads, nome));
        const fileId = await driveFotos.enviarFoto(buffer, nome, { tipo: 'membros' });
        const urlNova = `/api/imagens/membros/${fileId}`;
        try {
            const atualizada = await pool.query(
                'UPDATE membros SET foto_url = $1 WHERE foto_url = $2',
                [urlNova, urlAntiga]
            );
            if (!atualizada.rowCount) {
                throw new Error('A referência da foto mudou durante a migração.');
            }
            console.log(`Foto migrada para Drive; membros atualizados: ${atualizada.rowCount}.`);
        } catch (error) {
            try {
                await driveFotos.excluirFoto(fileId);
            } catch (erroLimpeza) {
                console.error('Não foi possível remover o arquivo enviado durante a falha:', erroLimpeza.code || erroLimpeza.name);
            }
            throw error;
        }
    }
}

migrar()
    .catch((error) => {
        console.error('Falha ao migrar fotos locais:', error.code || error.name, error.message);
        process.exitCode = 1;
    })
    .finally(() => pool.end());
