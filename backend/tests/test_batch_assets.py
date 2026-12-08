from io import BytesIO
import pytest
from PIL import Image
from fastapi.testclient import TestClient
from app.main import app
from app.database import SessionLocal
from app.models import Asset, Job
from app.config import settings
from .conftest import auth_headers


@pytest.fixture
def batch_setup(monkeypatch):
    import app.main as main
    monkeypatch.setattr(main, 'queue_job', lambda _: None)
    with TestClient(app) as client:
        headers = auth_headers(client)
        import uuid
        suffix = uuid.uuid4().hex[:8]
        categories = [client.post('/api/v1/categories', headers=headers, json={'name': f'batch-{suffix}-{i}'}).json()['id'] for i in range(3)]
        def create(category, image=False):
            data = {'category_id': category, 'mode': 'manual', 'prompt_text': 'Keep original prompt', 'force': 'true'}
            files = None
            if image:
                buf = BytesIO(); Image.new('RGB', (20, 20), 'blue').save(buf, 'PNG')
                files = {'files': ('batch.png', buf.getvalue(), 'image/png')}
            return client.post('/api/v1/assets/upload', headers=headers, data=data, files=files).json()['items'][0]['id']
        ids = [create(categories[0], True), create(categories[0]), create(categories[2])]
        client.post('/api/v1/comfyui-keys', headers=headers, json={'name': 'batch-key-'+suffix, 'key': 'batch-secret-'+suffix, 'category_ids': categories[:2]})
        yield client, headers, {'X-API-Key': 'batch-secret-'+suffix}, categories, ids


def test_batch_move_and_delete_files_jobs(batch_setup):
    client, headers, _, categories, ids = batch_setup
    chosen = ids[:2]
    with SessionLocal() as db:
        a = db.get(Asset, chosen[0])
        paths = [settings.data_dir / a.image_path, settings.data_dir / a.thumbnail_path]
        db.add(Job(asset_id=a.id, status='completed')); db.commit()
    result = client.post('/api/v1/assets/batch', headers=headers, json={'action':'move','asset_ids':chosen+[chosen[0]],'category_id':categories[1]})
    assert result.status_code == 200 and result.json()['count'] == 2
    for id in chosen:
        asset = client.get(f'/api/v1/assets/{id}',headers=headers).json()
        assert asset['category_id'] == categories[1] and asset['prompt_text'] == 'Keep original prompt'
    assert all(p.exists() for p in paths)
    result = client.post('/api/v1/assets/batch',headers=headers,json={'action':'delete','asset_ids':chosen})
    assert result.status_code == 200 and result.json()['count'] == 2
    assert not any(p.exists() for p in paths)
    with SessionLocal() as db:
        assert db.query(Job).filter(Job.asset_id.in_(chosen)).count() == 0
        assert db.get(Asset, ids[2]) is not None


def test_batch_permissions_and_missing_ids_are_atomic(batch_setup):
    client, admin, scoped, categories, ids = batch_setup
    for action in ('move', 'delete'):
        result = client.post('/api/v1/assets/batch',headers=scoped,json={'action':action,'asset_ids':[ids[0],ids[2]],'category_id':categories[1]})
        assert result.status_code == 403
    assert client.post('/api/v1/assets/batch',headers=scoped,json={'action':'move','asset_ids':[ids[0]],'category_id':categories[2]}).status_code == 403
    assert client.post('/api/v1/assets/batch',headers=admin,json={'action':'delete','asset_ids':[ids[0],999999999]}).status_code == 404
    assert client.get(f'/api/v1/assets/{ids[0]}',headers=admin).json()['category_id'] == categories[0]
    assert client.post('/api/v1/assets/batch',headers=scoped,json={'action':'move','asset_ids':ids[:2],'category_id':categories[1]}).status_code == 200


@pytest.mark.parametrize('source', ['asset', 'job'])
def test_active_assets_block_entire_deletion(batch_setup, source):
    client, headers, _, _, ids = batch_setup
    with SessionLocal() as db:
        if source == 'asset': db.get(Asset, ids[1]).status = 'processing'
        else: db.add(Job(asset_id=ids[1],status='pending'))
        db.commit()
    assert client.post('/api/v1/assets/batch',headers=headers,json={'action':'delete','asset_ids':ids[:2]}).status_code == 409
    assert all(client.get(f'/api/v1/assets/{id}',headers=headers).status_code == 200 for id in ids)


def test_batch_input_validation(batch_setup):
    client, headers, _, _, ids = batch_setup
    for payload in ({'action':'delete','asset_ids':[]}, {'action':'delete','asset_ids':ids*167}, {'action':'other','asset_ids':ids}):
        assert client.post('/api/v1/assets/batch',headers=headers,json=payload).status_code == 422
    assert client.post('/api/v1/assets/batch',headers=headers,json={'action':'move','asset_ids':ids}).status_code == 400
    assert client.post('/api/v1/assets/batch',headers=headers,json={'action':'move','asset_ids':ids,'category_id':99999999}).status_code == 404
    assert client.post('/api/v1/assets/batch',json={'action':'delete','asset_ids':ids}).status_code == 401


def test_commit_failure_keeps_files_and_rows(batch_setup, monkeypatch):
    from sqlalchemy.orm import Session
    client, headers, _, _, ids = batch_setup
    with SessionLocal() as db:
        path = settings.data_dir / db.get(Asset, ids[0]).image_path
    def fail(_): raise RuntimeError('simulated commit failure')
    with monkeypatch.context() as patch:
        patch.setattr(Session, 'commit', fail)
        with pytest.raises(RuntimeError, match='simulated'):
            client.post('/api/v1/assets/batch',headers=headers,json={'action':'delete','asset_ids':ids[:2]})
    assert path.exists()
    assert client.get(f'/api/v1/assets/{ids[0]}',headers=headers).status_code == 200
