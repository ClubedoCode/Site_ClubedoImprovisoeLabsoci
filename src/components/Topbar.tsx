import { Link } from 'react-router-dom';
import { contato } from '../config/contato';

interface TopbarProps {
  instagram: string;
}

export default function Topbar({ instagram }: TopbarProps) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        {contato.telefone && <span>Contato: {contato.telefone}</span>}
        <span>Oficinas: Qui às 18hrs / Sex às 15 hrs</span>
      </div>
      <div className="topbar-right">
        <a href={instagram} target="_blank" rel="noopener noreferrer" className="insta">
          Instagram
        </a>
        {contato.youtube && (
          <a href={contato.youtube} target="_blank" rel="noopener noreferrer">
            YouTube
          </a>
        )}
        {contato.whatsapp && (
          <a href={contato.whatsapp} target="_blank" rel="noopener noreferrer">
            WhatsApp
          </a>
        )}
        <Link to="/admin/login" className="topbar-affiliate">
          Afiliado
        </Link>
      </div>
    </header>
  );
}
