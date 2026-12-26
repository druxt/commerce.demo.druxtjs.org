// Keeps the signed-in console attached to its session, and forgets the role
// check when the account changes. Signed out, it hears nothing more of the
// session.
export default ({ store }) => {
  const follow = (loggedIn) => store.dispatch(loggedIn ? 'session/attach' : 'session/detach')
  follow((store.state.auth || {}).loggedIn)
  store.watch(
    (s) => (s.auth || {}).loggedIn,
    (loggedIn) => {
      store.commit('operator/reset')
      follow(loggedIn)
    }
  )
}
