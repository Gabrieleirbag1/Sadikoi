"""Fills the review video database: a review account, Gabriel, Alice, Tom, and "Review Group"
with today's question already answered by the others and a few chat messages.

    python scripts/review-video/seed.py <path of Sadikoi-API> <database file>
"""
import datetime
import os
import sys

api_root, db_file = sys.argv[1], os.path.abspath(sys.argv[2])
sys.path.insert(0, os.path.join(api_root, 'src'))
os.chdir(os.path.join(api_root, 'src'))

from werkzeug.security import generate_password_hash  # noqa: E402

from builder import current_window_start  # noqa: E402
from db import db  # noqa: E402
from manage import create_migration_app  # noqa: E402
from models import (  # noqa: E402
    ChatMessageModel, GroupModel, GroupUser, QuestionModel, QuestionVote, QuestionVoteTarget, UserModel,
)

REVIEW_EMAIL = os.environ.get('REVIEW_EMAIL', 'review@sadikoi.test')
REVIEW_PASSWORD = os.environ.get('REVIEW_PASSWORD', 'ReviewPassw0rd!2026')


def now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


app = create_migration_app(f'sqlite:///{db_file}')
with app.app_context():
    def user(name: str, **extra) -> UserModel:
        password = generate_password_hash(extra.pop('password', 'Passw0rd!Demo'), method='pbkdf2:sha256')
        u = UserModel(username=name, email=extra.pop('email', f'{name.lower()}@sadikoi.test'),
                      password=password, language='en', **extra)
        db.session.add(u)
        db.session.flush()
        return u

    review = user('review_account', email=REVIEW_EMAIL, password=REVIEW_PASSWORD, skip_device_verification=True)
    gabriel, alice, tom = user('Gabriel'), user('Alice'), user('Tom')

    group = GroupModel(name='Review Group', description='Demo group for the App Store review',
                       themes=['soiree'], daily_reset_timestamp=datetime.time(0, 0))
    db.session.add(group)
    db.session.flush()
    db.session.add(GroupUser(user_id=gabriel.id, group_id=group.id, role='admin'))
    for member in (review, alice, tom):
        db.session.add(GroupUser(user_id=member.id, group_id=group.id, role='member'))

    # Question 1 of the pool: "Who'd be the first to throw up at a party?" (vote for a member).
    question = QuestionModel(question_id=1, theme='soiree', enableSelfVote=True, enableMultipleVoting=False,
                             voteNumberLimit=1, canWrite=False, item_name='bonnet_honte',
                             date=current_window_start(group), group_id=group.id)
    db.session.add(question)
    db.session.flush()
    for voter, target, minutes in ((alice, gabriel, 50), (tom, gabriel, 40), (gabriel, tom, 30)):
        vote = QuestionVote(date=now() - datetime.timedelta(minutes=minutes), voterUser_id=voter.id,
                            question_id=question.id, group_id=group.id)
        db.session.add(vote)
        db.session.flush()
        db.session.add(QuestionVoteTarget(vote_id=vote.id, votedUser_id=target.id))

    for author, text, minutes in ((alice, 'Haha Gabriel again 😂', 35), (gabriel, 'No way, Tom is way worse!', 28),
                                  (tom, 'Excuse me?? 😅', 25), (gabriel, 'Who else is coming on Saturday?', 20)):
        db.session.add(ChatMessageModel(content=text, timestamp=now() - datetime.timedelta(minutes=minutes),
                                        user_id=author.id, group_id=group.id))
    db.session.commit()
    print(f'Seeded group {group.id} in {db_file}')
