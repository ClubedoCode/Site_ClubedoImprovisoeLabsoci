// Executar exclusivamente em banco de desenvolvimento. Cria e remove dados de teste.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env'), quiet: true });
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { pool } = require('../../db.cjs');
const sharp = require('sharp');
const driveFotos = require('../../googleDrive.cjs');
const base = `http://127.0.0.1:${process.env.PORT || 3000}/api`;
const marker = `CDI_TESTE_PG_${Date.now()}_${process.pid}`;
const url = `/images/${marker}.jpg`;
let cookie = '';
let id;
let memberId;
let criouImagem = false;
const imagensGaleriaEnviadas = [];
async function req(route, method='GET', body, auth=true) {
    const r = await fetch(`${base}${route}`, {
        method, headers: { ...(body !== undefined ? {'Content-Type':'application/json'} : {}), ...(auth && cookie ? {Cookie:cookie} : {}) },
        ...(body !== undefined ? {body:JSON.stringify(body)} : {}),
    });
    const json = await r.json();
    const setCookie = r.headers.get('set-cookie');
    if (setCookie && route === '/login' && r.ok) cookie=setCookie.split(';')[0];
    return {status:r.status,json};
}
async function reqImagem(route, buffer, auth=true) {
    const form = new FormData();
    form.append('imagem', new Blob([buffer], {type:'image/png'}), 'foto-teste.png');
    const r = await fetch(`${base}${route}`, {
        method: 'POST',
        headers: auth && cookie ? {Cookie:cookie} : {},
        body: form,
    });
    return {status:r.status,json:await r.json()};
}
function expectStatus(r,status) { assert.equal(r.status,status,`Esperado HTTP ${status}, recebido ${r.status}`); return r.json.data; }
async function main() {
    const membros=expectStatus(await req('/membros'),200);
    assert.ok(membros.length,'Migre os membros primeiro');
    assert.ok(membros.every(m=>!Object.hasOwn(m,'matricula')),'Matrícula exposta');
    expectStatus(await req('/membros','POST',{nome:marker+'_MEMBRO',funcao:'Teste'},false),401);
    expectStatus(await req('/login','POST',{usuario:process.env.ADMIN_USER,senha:process.env.ADMIN_PASSWORD}),200);
    assert.ok(cookie);
    const membroCriado=expectStatus(await req('/membros','POST',{
        nome:marker+'_MEMBRO',funcao:'Teste',ativo:true,
    }),201);
    memberId=membroCriado.id;
    assert.equal(membroCriado.nome,marker+'_MEMBRO');
    assert.equal(membroCriado.ativo,true);
    const membroEditado=expectStatus(await req(`/membro/${memberId}`,'PUT',{
        nome:marker+'_MEMBRO_EDITADO',funcao:'Coordenação',ativo:true,
    }),200);
    assert.equal(membroEditado.funcao,'Coordenação');
    expectStatus(await req(`/membro/${memberId}`,'PUT',{
        nome:'   ',funcao:'Teste',ativo:true,
    }),400);
    const original={nome:marker,data:'2026-12-01',hora:'18:00:00',local:'Teste local',proj:'cdi',categoria:'oficina',concluido:false,entrada:'Gratuita',capa_url:url,imagens:[url],membros:[memberId],tags:['tag-A','tag-B']};
    expectStatus(await req('/eventos','POST',original,false),401);
    const criado=expectStatus(await req('/eventos','POST',original),201);
    id=criado.id; criouImagem=true;
    assert.equal(criado.data,'2026-12-01'); assert.equal(criado.hora,'18:00:00'); assert.equal(criado.capa_url,url);
    assert.equal(criado.concluido,false); assert.equal(criado.entrada,'Gratuita');
    const tags=expectStatus(await req(`/evento/${id}/tags`),200);
    assert.deepEqual(tags.map(t=>t.tag).sort(),['tag-A','tag-B']);
    const equipe=expectStatus(await req(`/evento/${id}/membros`),200);
    assert.equal(equipe.length,1); assert.equal(equipe[0].id,memberId);
    assert.ok(!Object.hasOwn(equipe[0],'matricula'));
    assert.equal(expectStatus(await req(`/evento/${id}/imagens`),200)[0].url,url);
    const imagem=await pool.query('SELECT count(*)::int AS n FROM imagens WHERE url=$1',[url]);
    assert.equal(imagem.rows[0].n,1,'Capa e galeria devem reaproveitar imagem');
    const png=await sharp({
        create:{width:2,height:2,channels:3,background:{r:220,g:80,b:40}},
    }).png().toBuffer();
    expectStatus(await reqImagem(`/evento/${id}/imagens`,png,false),401);
    const fotoGaleria=expectStatus(await reqImagem(`/evento/${id}/imagens`,png),201);
    imagensGaleriaEnviadas.push(fotoGaleria.url);
    assert.match(fotoGaleria.url,/^\/(?:uploads\/eventos\/|api\/imagens\/eventos\/)/);
    assert.ok(
        expectStatus(await req(`/evento/${id}/imagens`),200)
            .some(imagemEvento=>imagemEvento.url===fotoGaleria.url),
        'A foto enviada não foi associada à galeria do evento'
    );
    let ausente=2147483647;
    while ((await pool.query('SELECT 1 FROM membros WHERE id=$1',[ausente])).rowCount) ausente--;
    expectStatus(await req(`/evento/${id}`,'PUT',{...original,nome:marker+'_INVALIDO',membros:[ausente]}),400);
    assert.equal(expectStatus(await req(`/evento/${id}`),200).nome,marker,'Rollback de edição falhou');
    assert.deepEqual(expectStatus(await req(`/evento/${id}/tags`),200).map(t=>t.tag).sort(),['tag-A','tag-B']);
    assert.equal(expectStatus(await req(`/evento/${id}/membros`),200)[0].id,memberId);
    expectStatus(await req('/eventos','POST',{...original,nome:marker+'_DATA_INVALIDA',data:'2026-02-30'}),400);
    expectStatus(await req('/eventos','POST',{...original,nome:marker+'_MEMBRO_INVALIDO',membros:[ausente]}),400);
    const inval=await pool.query('SELECT count(*)::int AS n FROM eventos WHERE nome IN ($1,$2)',[marker+'_DATA_INVALIDA',marker+'_MEMBRO_INVALIDO']);
    assert.equal(inval.rows[0].n,0);
    const editado=expectStatus(await req(`/evento/${id}`,'PUT',{...original,nome:marker+'_EDITADO',concluido:true,tags:['nova']}),200);
    assert.equal(editado.concluido,true);
    assert.deepEqual(expectStatus(await req(`/evento/${id}/tags`),200).map(t=>t.tag),['nova']);
    const avisoRemocao=await req(`/membro/${memberId}`,'DELETE');
    expectStatus(avisoRemocao,409);
    assert.equal(avisoRemocao.json.vinculos,1);
    expectStatus(await req(`/membro/${memberId}?forcar=1`,'DELETE'),200);
    memberId=undefined;
    assert.equal(expectStatus(await req(`/evento/${id}`),200).id,id,'A remoção do membro também removeu o evento');
    assert.deepEqual(expectStatus(await req(`/evento/${id}/membros`),200),[]);
    expectStatus(await req(`/evento/${id}`,'DELETE'),200);
    expectStatus(await req(`/evento/${id}`),404);
    for(const suffix of ['membros','imagens','tags']) assert.deepEqual(expectStatus(await req(`/evento/${id}/${suffix}`),200),[]);
    expectStatus(await req('/logout','POST'),200);
    cookie='';
    expectStatus(await req('/eventos','POST',original,false),401);
    console.log('PASSOU: autenticação, criação, leitura, edição, exclusão, tags múltiplas, capa/galeria, privacidade, rollback e cascata.');
}
main().catch(err=>{console.error(err.message);process.exitCode=1;}).finally(async()=>{
    try {
        // Somente registros marcados por esta execução; não remove dados reais.
        await pool.query('DELETE FROM eventos WHERE nome IN ($1,$2,$3,$4,$5)',[marker,marker+'_EDITADO',marker+'_INVALIDO',marker+'_DATA_INVALIDA',marker+'_MEMBRO_INVALIDO']);
        await pool.query('DELETE FROM evento_membro WHERE membro_id IN (SELECT id FROM membros WHERE nome IN ($1,$2))',[marker+'_MEMBRO',marker+'_MEMBRO_EDITADO']);
        await pool.query('DELETE FROM membros WHERE nome IN ($1,$2)',[marker+'_MEMBRO',marker+'_MEMBRO_EDITADO']);
        if(criouImagem) await pool.query(`DELETE FROM imagens i WHERE url=$1 AND NOT EXISTS(SELECT 1 FROM eventos e WHERE e.capa_id=i.id) AND NOT EXISTS(SELECT 1 FROM evento_imagem ei WHERE ei.imagem_id=i.id)`,[url]);
        for(const imagemUrl of imagensGaleriaEnviadas) {
            const arquivoLocal=imagemUrl.match(/^\/uploads\/eventos\/([\da-f-]+\.webp)$/i);
            const idDrive=imagemUrl.match(/^\/api\/imagens\/eventos\/([\da-z_-]+)$/i);
            if(arquivoLocal) {
                const uploads=path.resolve(__dirname,'../..',process.env.UPLOADS_DIR||'uploads');
                try { await fs.unlink(path.join(uploads,'eventos',arquivoLocal[1])); }
                catch(err) { if(err.code!=='ENOENT') throw err; }
            } else if(idDrive) {
                try { await driveFotos.excluirFoto(idDrive[1]); }
                catch(err) {
                    if(err.code!==404 && err.response?.status!==404) throw err;
                }
            }
            await pool.query(`DELETE FROM imagens i WHERE url=$1
                AND NOT EXISTS(SELECT 1 FROM eventos e WHERE e.capa_id=i.id)
                AND NOT EXISTS(SELECT 1 FROM evento_imagem ei WHERE ei.imagem_id=i.id)`,[imagemUrl]);
        }
    } catch(err){console.error('Falha na limpeza dos dados de teste:',err.code||err.name);process.exitCode=1;}
    await pool.end();
});
