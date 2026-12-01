const FORMATOS_ACEITOS = ['image/jpeg', 'image/png', 'image/webp'];
const QUALIDADES = [0.92, 0.88, 0.84, 0.8, 0.76, 0.72];
const TAMANHO_MAXIMO_PADRAO = 3.5 * 1024 * 1024;
const FATOR_REDUCAO_DIMENSOES = 0.9;

export const DIMENSOES_FOTO_MEMBRO = { larguraMaxima: 800, alturaMaxima: 800 };
export const DIMENSOES_FOTO_EVENTO = { larguraMaxima: 1600, alturaMaxima: 900 };

interface OpcoesCompressao {
  larguraMaxima: number;
  alturaMaxima: number;
  tamanhoMaximoBytes?: number;
}

function codificarWebp(canvas: HTMLCanvasElement, qualidade: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('O navegador não conseguiu comprimir a imagem.'));
        return;
      }
      if (blob.type !== 'image/webp') {
        reject(new Error('O navegador não oferece suporte à conversão para WebP.'));
        return;
      }
      resolve(blob);
    }, 'image/webp', qualidade);
  });
}

export async function comprimirImagem(
  arquivo: File,
  { larguraMaxima, alturaMaxima, tamanhoMaximoBytes = TAMANHO_MAXIMO_PADRAO }: OpcoesCompressao
): Promise<File> {
  if (!FORMATOS_ACEITOS.includes(arquivo.type)) {
    throw new Error('Use uma imagem JPEG, PNG ou WebP.');
  }

  const larguraDeLeitura = Math.max(larguraMaxima, alturaMaxima);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(arquivo, {
      resizeWidth: larguraDeLeitura,
      resizeQuality: 'high',
    });
  } catch (erro) {
    const detalhe = erro instanceof Error ? ` ${erro.message}` : '';
    throw new Error(
      `O navegador não conseguiu abrir a imagem para otimização.${detalhe}`,
      { cause: erro }
    );
  }

  try {
    const escala = Math.min(
      1,
      larguraMaxima / bitmap.width,
      alturaMaxima / bitmap.height
    );
    let largura = Math.max(1, Math.round(bitmap.width * escala));
    let altura = Math.max(1, Math.round(bitmap.height * escala));

    for (let tentativa = 0; tentativa < 8; tentativa += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = largura;
      canvas.height = altura;
      const contexto = canvas.getContext('2d');
      if (!contexto) throw new Error('Não foi possível preparar a imagem para compressão.');
      contexto.drawImage(bitmap, 0, 0, largura, altura);

      for (const qualidade of QUALIDADES) {
        const blob = await codificarWebp(canvas, qualidade);
        if (blob.size <= tamanhoMaximoBytes) {
          const nome = arquivo.name.replace(/\.[^.]+$/, '') || 'imagem';
          return new File([blob], `${nome}.webp`, {
            type: 'image/webp',
            lastModified: arquivo.lastModified,
          });
        }
      }

      largura = Math.max(1, Math.floor(largura * FATOR_REDUCAO_DIMENSOES));
      altura = Math.max(1, Math.floor(altura * FATOR_REDUCAO_DIMENSOES));
    }

    throw new Error('Não foi possível reduzir a imagem o suficiente para enviá-la.');
  } finally {
    bitmap.close();
  }
}
