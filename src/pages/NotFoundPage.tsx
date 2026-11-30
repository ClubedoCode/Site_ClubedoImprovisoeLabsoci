import { Link } from 'react-router-dom';
import Navbar from '../components/Navbar';
import { temaClube } from '../config/temas';
import { useTemaFixo } from '../context/TemaContext';
import '../styles/evento-detalhe.css';

export default function NotFoundPage() {
  useTemaFixo(temaClube);

  return (
    <>
      <header className="event-detail-hero">
        <img src="/images/tela.jpg" alt="" className="detail-hero-img" />
        <Navbar />
      </header>

      <main className="detail-status">
        <h1>Página não encontrada</h1>
        <p>O endereço que você tentou acessar não existe ou foi movido.</p>
        <Link to="/" className="back-button">← Voltar para o início</Link>
      </main>
    </>
  );
}
