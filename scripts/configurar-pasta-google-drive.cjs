const path = require('node:path');
const driveFotos = require('../googleDrive.cjs');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

driveFotos.renomearPasta('Site')
    .then(() => console.log('Pasta privada do Google Drive configurada como Site.'))
    .catch((error) => {
        console.error('Não foi possível configurar a pasta do Google Drive:', error.code || error.name);
        process.exitCode = 1;
    });
