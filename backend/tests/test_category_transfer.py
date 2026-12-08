import pytest
from .test_batch_assets import batch_setup
from app.database import SessionLocal
from app.models import Asset, Job, Category, ComfyApiKey, User
from app.config import settings


def test_transfer_all_and_delete_preserves_assets_jobs_and_files(batch_setup):
    client, headers, _, categories, ids = batch_setup
    with SessionLocal() as db:
        original = db.get(Asset, ids[0])
        path = settings.data_dir / original.image_path
        db.add(Job(asset_id=original.id, status='pending'))
        for i in range(501):
            db.add(Asset(category_id=categories[0],original_filename='',image_path='',thumbnail_path='',image_hash='',prompt_text=f'bulk {i}',status='saved'))
        db.commit()
    result=client.delete(f'/api/v1/categories/{categories[0]}',headers=headers,params={'target_category_id':categories[1]})
    assert result.status_code==200 and result.json()['moved_count']==503
    assert path.exists()
    with SessionLocal() as db:
        assert db.get(Category,categories[0]) is None
        assert db.query(Asset).filter(Asset.category_id==categories[1]).count()==503
        assert db.get(Asset,ids[0]).prompt_text=='Keep original prompt'
        assert db.query(Job).filter(Job.asset_id==ids[0]).first().status=='pending'


def test_invalid_transfer_does_not_change_data(batch_setup):
    client, headers, scoped, categories, ids=batch_setup
    endpoint=f'/api/v1/categories/{categories[0]}'
    assert client.delete(endpoint,headers=headers).status_code==409
    assert client.delete(endpoint,headers=headers,params={'target_category_id':categories[0]}).status_code==400
    assert client.delete(endpoint,headers=headers,params={'target_category_id':999999999}).status_code==404
    assert client.delete(endpoint,headers=scoped,params={'target_category_id':categories[1]}).status_code==403
    assert client.get(f'/api/v1/assets/{ids[0]}',headers=headers).json()['category_id']==categories[0]
    # Empty category deletion still works.
    assert client.delete(f'/api/v1/categories/{categories[1]}',headers=headers).status_code==200


def test_category_delete_revokes_permissions_without_expanding_keys(batch_setup):
    client, headers, scoped, categories, ids=batch_setup
    key=client.post('/api/v1/comfyui-keys',headers=headers,json={'name':f'only-source-{categories[0]}','key':f'only-source-secret-{categories[0]}','category_ids':[categories[0]]}).json()
    user=client.post('/api/v1/users',headers=headers,json={'username':f'category-user-{categories[0]}','password':'test-password','role':'user','category_ids':[categories[0]]}).json()
    result=client.delete(f'/api/v1/categories/{categories[0]}',headers=headers,params={'target_category_id':categories[1]})
    assert result.status_code==200 and result.json()['disabled_key_count']==1
    with SessionLocal() as db:
        item=db.get(ComfyApiKey,key['id'])
        assert not item.enabled and not item.category_access
        assert not db.get(User,user['id']).category_access
    assert client.get('/api/v1/categories',headers={'X-API-Key':f'only-source-secret-{categories[0]}'}).status_code==401
    assert [c['id'] for c in client.get('/api/v1/categories',headers=scoped).json()]==[categories[1]]


def test_category_transfer_commit_failure_rolls_back(batch_setup,monkeypatch):
    from sqlalchemy.orm import Session
    client,headers,_,categories,ids=batch_setup
    def fail(_): raise RuntimeError('commit failed')
    with monkeypatch.context() as patch:
        patch.setattr(Session,'commit',fail)
        with pytest.raises(RuntimeError,match='commit failed'):
            client.delete(f'/api/v1/categories/{categories[0]}',headers=headers,params={'target_category_id':categories[1]})
    with SessionLocal() as db:
        assert db.get(Category,categories[0]) is not None
        assert db.get(Asset,ids[0]).category_id==categories[0]
